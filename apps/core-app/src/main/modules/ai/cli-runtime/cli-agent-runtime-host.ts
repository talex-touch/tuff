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
  CliAgentRuntimeHostOptions,
  CliAuditRecord,
  CliAvailableCommand,
  CliCapabilityReadinessStage,
  CliDriverResolution,
  CliExecuteRuntimeOptions,
  CliNativeSessionRecord,
  CliNativeSessionStore,
  CliPermissionDecision,
  CliPermissionDecisionWithOption,
  CliPermissionRequest,
  CliPlanEntry,
  CliRuntimeClient,
  CliRuntimeKind,
  CliRuntimePermissionMode,
  CliRuntimeProtocol,
  CliWorktreeRequestOptions,
  ClosedCliConversationSession,
  ExtendedCliRuntimeSession,
  ExtendedCliRuntimeStreamEvent,
  LiveCliKindCapabilitySnapshot,
  LiveCliProtocolCapabilitySnapshot,
  ReleaseWorktreeOptions,
  ReleaseWorktreeResult,
  ValidClaudePermissionMode,
  WorktreeDiffResult,
  WorktreeLease
} from './types'
import type { IntelligenceMessageAttachment } from '@talex-touch/tuff-intelligence'
import type { LocalAiCliProviderId } from '@talex-touch/utils/transport/events/local-ai-cli'
import type {
  WorkspaceExternalCliCommand,
  WorkspaceExternalCliPendingPermission,
  WorkspaceExternalCliPlanEntry,
  WorkspaceExternalCliState
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { DefaultHerdrAcpCapabilityBridge } from '../../herdr-core/acp-capability-bridge'
import type { NativeSessionLeaseRegistry } from '../../local-ai-cli/native-session-lease'
import type { PiWorkspaceAuthority } from '../pi-agent-runtime-host'
import type {
  PiRuntimeRunResult,
  PiRuntimeStartPayload,
  PiRuntimeSteerItem,
  PiRuntimeUsage
} from '../pi-agent-runtime-protocol'
import type { GitWorktreeManager } from '../worktree'
import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import {
  AcpClient,
  ClaudeStreamClient,
  CodexAppServerClient,
  OmpAcpClient
} from '@talex-touch/tuff-intelligence'
import { createLogger } from '../../../utils/logger'
import {
  HERDR_ACP_CLIENT_CAPABILITIES,
  isHerdrAcpCapabilityMethod,
  isHerdrAcpMutatingMethod
} from '../../herdr-core/acp-capability-bridge'
import { nativeSessionLeaseRegistry } from '../../local-ai-cli/native-session-lease'
import { buildObjectivePrompt } from '../pi-agent-run-log'
import {
  createRunCancelledError,
  createRunFailedError,
  createRunInterruptedError,
  isPiRuntimeControlError
} from '../pi-agent-runtime-control-error'
import { withExecutableDirOnPath } from '../providers/cli/cli-executable'
import { PI_CLI_PROVIDER_ID } from '../providers/pi-cli-runtime'
import { projectRunFailureDetail } from '../run-failure-detail'
import { measureToolOutput, turnWaterfall } from '../turn-waterfall-trace'
import { gitWorktreeManager, isGitWorktreeError } from '../worktree'
import {
  CLI_DRIVER_REGISTRY,
  cliDefaultModelLabel,
  cliProviderIdForKind,
  localAiCliProviderForKind,
  parseWorktreeRequestOptions,
  resolveCliDriver,
  resolveCliPermissionRisk,
  resolveCliProfileKind
} from './driver-resolver'
import {
  buildCliHandoffPrompt,
  collectWorkspaceGitStateDigest,
  findPreviousExecutorLabel,
  formatExecutorDisplayLabel,
  getLatestHistorySeq,
  resolveCliHandoffWindow,
  UNSYNCED_HANDOFF_WATERMARK_SEQ
} from './portable-handoff'
import { DEFAULT_WARM_POOL_MAX_SESSIONS } from './warm-pool-governor'

const cliHostLog = createLogger('Intelligence').child('CliAgentRuntimeHost')

const DATA_URL_IMAGE_PATTERN = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i
const MAX_CLI_TOOL_OUTPUT_CHARS = 64 * 1024
const MAX_TRACKED_RUN_PROTOCOLS = 256
const MAX_TRACKED_CONVERSATION_STATES = 256
const MAX_TRACKED_SYNC_WATERMARKS = 1024
const DEFAULT_SESSION_IDLE_TTL_MS = 15 * 60 * 1000
const DEFAULT_MAX_PERSISTENT_CODEX_CLIENTS = 6
const PROVIDER_MODEL_SENTINELS = new Set<string>([
  PI_CLI_PROVIDER_ID,
  ...Object.values(CLI_DRIVER_REGISTRY).map((descriptor) => descriptor.providerId)
])
const VALID_CLAUDE_PERMISSION_MODES = new Set<string>([
  'manual',
  'plan',
  'acceptEdits',
  'dontAsk',
  'auto'
])
const VALID_CLI_PERMISSION_MODES = new Set<CliRuntimePermissionMode>([
  'read-only',
  'review',
  'workspace-write',
  'full'
])
const READINESS_STAGE_RANK: Record<CliCapabilityReadinessStage, number> = {
  binary_found: 1,
  handshake_ok: 2,
  http_mcp_ready: 3
}

function normalizeCliPermissionMode(value: unknown): CliRuntimePermissionMode | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim() as CliRuntimePermissionMode
  return VALID_CLI_PERMISSION_MODES.has(trimmed) ? trimmed : undefined
}

function resolveClientHttpMcpStatus(
  protocol: CliRuntimeProtocol,
  client: CliRuntimeClient
): AcpHttpMcpSupportStatus {
  if (protocol === 'codex-app-server' || protocol === 'claude-stream-json') {
    return 'supported'
  }
  if (
    client.httpMcpStatus === 'supported' ||
    client.httpMcpStatus === 'unsupported' ||
    client.httpMcpStatus === 'unknown'
  ) {
    return client.httpMcpStatus
  }
  if (typeof client.supportsHttpMcp === 'boolean') {
    return client.supportsHttpMcp ? 'supported' : 'unsupported'
  }
  const mcpCaps = client.agentCapabilities?.mcpCapabilities
  if (!mcpCaps) return 'unknown'
  return mcpCaps.http === true ? 'supported' : 'unsupported'
}
const CAPABILITY_PERMISSION_OPTIONS: readonly AcpPermissionOption[] = Object.freeze([
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }
])
const FATAL_SESSION_ERROR_PATTERN =
  /PROTOCOL_INVALID|protocol error|client is closed|client closed|stdout closed|exited with|exited by signal|EPIPE|ERR_STREAM_DESTROYED|already has an active turn|failed to write|ENOENT|spawn /i

function isFatalCliSessionError(error: unknown): boolean {
  if (!error) return false
  if (typeof error === 'object' && 'code' in error) {
    const code = String((error as { code?: unknown }).code ?? '')
    if (code === 'PROTOCOL_INVALID' || code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED') {
      return true
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return FATAL_SESSION_ERROR_PATTERN.test(message)
}

function buildSteerPromptContent(
  text: string,
  attachments?: readonly IntelligenceMessageAttachment[]
): string | AcpPromptContent[] {
  const trimmed = text.trim()
  const blocks: AcpPromptContent[] = []
  if (trimmed) {
    blocks.push({ type: 'text', text: trimmed })
  }
  for (const attachment of attachments ?? []) {
    if (attachment.type !== 'image' || typeof attachment.dataUrl !== 'string') continue
    const match = DATA_URL_IMAGE_PATTERN.exec(attachment.dataUrl.trim())
    if (!match) continue
    blocks.push({
      type: 'image',
      mimeType: match[1]!.toLowerCase(),
      data: match[2]!
    })
  }
  if (blocks.length === 1 && blocks[0]!.type === 'text') {
    return blocks[0]!.text ?? trimmed
  }
  return blocks.length > 0 ? blocks : text
}

interface PersistentClientEntry {
  slotKey: string
  kind: CliRuntimeKind
  protocol: CliRuntimeProtocol
  executablePath: string
  argsKey: string
  mcpFingerprint: string
  hasMcpConfig: boolean
  hasHerdrCapabilities: boolean
  lastUsedAt: number
  client: CliRuntimeClient
}

interface PooledCliSession {
  key: string
  conversationId: string
  kind: CliRuntimeKind
  protocol: CliRuntimeProtocol
  cwd: string
  driverKey: string
  mcpFingerprint: string
  permissionMode?: string
  client: CliRuntimeClient
  ownsClient: boolean
  session: ExtendedCliRuntimeSession
  nativeSessionId: string
  syncedThroughMessageSeq?: number
  inUse: boolean
  lastUsedAt: number
  idleTimer?: NodeJS.Timeout
  configOptions: AcpConfigOption[]
  modes?: AcpSessionModeState
  availableCommands: WorkspaceExternalCliCommand[]
  plan?: WorkspaceExternalCliPlanEntry[]
  supportsSteering: boolean
}

interface ActiveCliRun {
  runId: string
  conversationId: string
  kind: CliRuntimeKind
  protocol: CliRuntimeProtocol
  client: CliRuntimeClient
  sessionId: string
  session: ExtendedCliRuntimeSession
  controller: AbortController
  payload: PiRuntimeStartPayload
  workspace?: PiWorkspaceAuthority
  herdrBridge: DefaultHerdrAcpCapabilityBridge | null
  cancelled: boolean
  interrupted: boolean
  timedOut: boolean
  timeoutMs: number
  donePromise: Promise<void>
  resolveDone: () => void
  pendingSteers: PiRuntimeSteerItem[]
  appendedSteerIds: Set<string>
  steerAttachments: Map<string, IntelligenceMessageAttachment[]>
  dispatchedSteerIds: Set<string>
  steerDrainInFlight: boolean
}

interface LastConversationMeta {
  kind: CliRuntimeKind
  protocol: CliRuntimeProtocol
  cwd: string
  nativeSessionId?: string
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function defaultSanitizeValue(value: unknown): unknown {
  if (typeof value === 'string') return value.slice(0, MAX_CLI_TOOL_OUTPUT_CHARS)
  if (value === null || typeof value !== 'object') return value
  try {
    const serialized = JSON.stringify(value)
    if (serialized === undefined) return null
    if (serialized.length <= MAX_CLI_TOOL_OUTPUT_CHARS) return value
    return `${serialized.slice(0, MAX_CLI_TOOL_OUTPUT_CHARS)}…[truncated]`
  } catch {
    return '[unserializable tool output]'
  }
}

function normalizeToolResultPayload(
  rawResult: unknown,
  sanitize: (value: unknown) => unknown
): { content: Array<{ type: 'text'; text: string }> } {
  const sanitized = sanitize(rawResult)
  if (typeof sanitized === 'string') {
    return { content: [{ type: 'text', text: sanitized.slice(0, MAX_CLI_TOOL_OUTPUT_CHARS) }] }
  }
  if (Array.isArray(sanitized)) {
    const textParts = sanitized
      .flatMap((block) => {
        if (
          block &&
          typeof block === 'object' &&
          'type' in block &&
          block.type === 'text' &&
          'text' in block
        ) {
          return typeof block.text === 'string' ? [block.text] : []
        }
        return []
      })
      .join('\n')
    if (textParts) {
      return { content: [{ type: 'text', text: textParts.slice(0, MAX_CLI_TOOL_OUTPUT_CHARS) }] }
    }
  }
  if (
    sanitized &&
    typeof sanitized === 'object' &&
    'content' in sanitized &&
    Array.isArray((sanitized as { content?: unknown }).content)
  ) {
    const textParts = (sanitized as { content: unknown[] }).content
      .flatMap((block) => {
        if (
          block &&
          typeof block === 'object' &&
          'type' in block &&
          block.type === 'text' &&
          'text' in block
        ) {
          return typeof block.text === 'string' ? [block.text] : []
        }
        return []
      })
      .join('\n')
    if (textParts) {
      return { content: [{ type: 'text', text: textParts.slice(0, MAX_CLI_TOOL_OUTPUT_CHARS) }] }
    }
  }
  let serialized = ''
  try {
    serialized = sanitized === undefined ? '' : (JSON.stringify(sanitized) ?? '')
  } catch {
    serialized = '[unserializable tool output]'
  }
  return { content: [{ type: 'text', text: serialized.slice(0, MAX_CLI_TOOL_OUTPUT_CHARS) }] }
}

/**
 * Strict Zero-Interference model forwarding guard:
 * When running under a workspace, ONLY forward `workspace.model` when
 * `workspace.providerId === cliProviderIdForKind(kind)` (and not a provider sentinel).
 * Never pass an OMP model to Codex/Claude or vice versa — omit so the CLI uses its native default.
 */
export function resolvePreferredCliModel(
  kind: CliRuntimeKind,
  payload: PiRuntimeStartPayload,
  workspace?: PiWorkspaceAuthority
): string | undefined {
  const expectedProviderId = cliProviderIdForKind(kind)
  const rawMetadataModel =
    payload.request.metadata &&
    typeof payload.request.metadata === 'object' &&
    !Array.isArray(payload.request.metadata) &&
    typeof (payload.request.metadata as Record<string, unknown>).model === 'string'
      ? ((payload.request.metadata as Record<string, unknown>).model as string).trim()
      : ''
  const explicitRequestModel =
    rawMetadataModel && !PROVIDER_MODEL_SENTINELS.has(rawMetadataModel)
      ? rawMetadataModel
      : undefined
  if (workspace) {
    if (workspace.providerId && workspace.providerId !== expectedProviderId) {
      return undefined
    }
    if (workspace.providerId === expectedProviderId) {
      const workspaceModel = workspace.model?.trim()
      if (workspaceModel && !PROVIDER_MODEL_SENTINELS.has(workspaceModel)) {
        return workspaceModel
      }
      return explicitRequestModel
    }
    return explicitRequestModel
  }
  if (explicitRequestModel) {
    return explicitRequestModel
  }
  for (const candidate of payload.profile.modelPreference ?? []) {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : ''
    if (trimmed && !PROVIDER_MODEL_SENTINELS.has(trimmed)) {
      return trimmed
    }
  }
  return undefined
}

function resolveReasoningEffort(workspace?: PiWorkspaceAuthority): string | undefined {
  const effort = workspace?.reasoningEffort
  if (!effort || String(effort) === 'auto') return undefined
  return effort
}

export function normalizeClaudePermissionMode(raw: unknown): ValidClaudePermissionMode | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!VALID_CLAUDE_PERMISSION_MODES.has(trimmed)) return undefined
  return trimmed as ValidClaudePermissionMode
}

function buildCliPromptContent(
  payload: PiRuntimeStartPayload,
  workspace: PiWorkspaceAuthority | undefined,
  options: {
    handoffBlock?: string
    resumedFromInterruption: boolean
  }
): string | AcpPromptContent[] {
  const objective = payload.run.objective || payload.request.objective || ''
  const objectiveWithInput = buildObjectivePrompt(objective, payload.request.input)
  const handoffBlock = options.handoffBlock?.trim() || ''
  const recoveryBlock = options.resumedFromInterruption
    ? '[Recovery Notice] A previous attempt of this task was interrupted before completion. Before making changes, inspect the current working directory state (including any partial edits or files already on disk) and continue from where the previous attempt left off without duplicating already-completed work.'
    : ''

  // Zero-Interference: never inject Tuff/Pi `profile.systemPrompt` into external CLI prompts.
  const promptText = [handoffBlock, recoveryBlock, objectiveWithInput].filter(Boolean).join('\n\n')

  const attachments = workspace?.modelAttachments ?? []
  if (attachments.length === 0) return promptText

  const imageBlocks: AcpPromptContent[] = []
  for (const attachment of attachments) {
    if (attachment.type !== 'image' || typeof attachment.dataUrl !== 'string') continue
    const match = DATA_URL_IMAGE_PATTERN.exec(attachment.dataUrl.trim())
    if (!match) continue
    imageBlocks.push({
      type: 'image',
      mimeType: match[1]!.toLowerCase(),
      data: match[2]!
    })
  }
  if (imageBlocks.length === 0) return promptText
  return [{ type: 'text', text: promptText }, ...imageBlocks]
}

function pickPermissionOption(
  options: readonly AcpPermissionOption[] | undefined,
  preferredKinds: readonly string[]
): AcpPermissionOption | undefined {
  if (!Array.isArray(options) || options.length === 0) return undefined
  for (const kind of preferredKinds) {
    const match = options.find(
      (option) => option.kind === kind && typeof option.optionId === 'string'
    )
    if (match) return match
  }
  return undefined
}

function normalizeKeyValues(
  value: Record<string, string> | ReadonlyArray<{ name: string; value: string }> | undefined
): Array<[string, string]> {
  if (!value) return []
  if (Array.isArray(value)) {
    return value
      .map((entry): [string, string] => [entry.name, entry.value])
      .sort(([a], [b]) => a.localeCompare(b))
  }
  return Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
}

function computeMcpFingerprint(
  mcpServers: readonly AcpMcpServerConfig[],
  strictMcpServers: boolean
): string {
  const canonical = {
    strict: strictMcpServers,
    servers: [...mcpServers]
      .map((server) => ({
        name: server.name,
        type: server.type,
        url: server.url,
        command: server.command,
        args: server.args,
        env: normalizeKeyValues(server.env),
        headers: normalizeKeyValues(server.headers)
      }))
      .sort((left, right) => left.name.localeCompare(right.name))
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

function normalizeAvailableCommands(
  commands: readonly CliAvailableCommand[] | undefined
): WorkspaceExternalCliCommand[] {
  if (!Array.isArray(commands)) return []
  const normalized: WorkspaceExternalCliCommand[] = []
  for (const cmd of commands) {
    if (!cmd || typeof cmd.name !== 'string') continue
    const name = cmd.name.trim()
    if (!name) continue
    const description = typeof cmd.description === 'string' ? cmd.description.trim() : ''
    const inputHint =
      (typeof cmd.inputHint === 'string' ? cmd.inputHint.trim() : '') ||
      (typeof cmd.input?.hint === 'string' ? cmd.input.hint.trim() : '')
    normalized.push({
      name,
      ...(description ? { description } : {}),
      ...(inputHint ? { inputHint } : {})
    })
  }
  return normalized
}

function normalizePlanEntries(
  entries: readonly CliPlanEntry[] | undefined
): WorkspaceExternalCliPlanEntry[] | undefined {
  if (!Array.isArray(entries)) return undefined
  const normalized: WorkspaceExternalCliPlanEntry[] = []
  for (const entry of entries) {
    if (!entry || typeof entry.content !== 'string') continue
    const content = entry.content.trim()
    if (!content) continue
    normalized.push({
      content,
      ...(typeof entry.status === 'string' && entry.status.trim()
        ? { status: entry.status.trim() }
        : {}),
      ...(typeof entry.priority === 'string' && entry.priority.trim()
        ? { priority: entry.priority.trim() }
        : {})
    })
  }
  return normalized
}

function getSessionNativeId(session: ExtendedCliRuntimeSession | null | undefined): string {
  if (!session) return ''
  const nativeId = typeof session.nativeSessionId === 'string' ? session.nativeSessionId.trim() : ''
  if (nativeId) return nativeId
  return typeof session.sessionId === 'string' ? session.sessionId.trim() : ''
}

function readSessionConfigOptions(session: ExtendedCliRuntimeSession): AcpConfigOption[] {
  if (typeof session.getConfigOptions === 'function') {
    const options = session.getConfigOptions()
    return Array.isArray(options) ? [...options] : []
  }
  const direct = (session as { configOptions?: unknown }).configOptions
  return Array.isArray(direct) ? [...(direct as AcpConfigOption[])] : []
}

function readSessionModes(session: ExtendedCliRuntimeSession): AcpSessionModeState | undefined {
  if (typeof session.getModes === 'function') {
    return session.getModes()
  }
  return session.modes
}

function readSessionAvailableCommands(
  session: ExtendedCliRuntimeSession
): WorkspaceExternalCliCommand[] {
  if (typeof session.getAvailableCommands === 'function') {
    return normalizeAvailableCommands(session.getAvailableCommands())
  }
  return []
}

async function pathsEquivalent(left: string, right: string): Promise<boolean> {
  if (path.resolve(left) === path.resolve(right)) return true
  const [resolvedLeft, resolvedRight] = await Promise.all([
    realpath(left).catch(() => path.resolve(left)),
    realpath(right).catch(() => path.resolve(right))
  ])
  return resolvedLeft === resolvedRight
}

function findReasoningConfigOption(
  options: readonly AcpConfigOption[]
): AcpConfigOption | undefined {
  return options.find(
    (opt) =>
      opt.category === 'thought_level' ||
      opt.id === 'thought_level' ||
      opt.id === 'reasoning_effort' ||
      opt.id === 'thinking_level'
  )
}

function findModelConfigOption(options: readonly AcpConfigOption[]): AcpConfigOption | undefined {
  return options.find((opt) => opt.category === 'model' || opt.id === 'model')
}

function createDefaultNativeSessionStore(): CliNativeSessionStore {
  type SessionStoreModule = typeof import('../../local-ai-cli/session-store') & {
    getExternalCliSessionForConversation?: (
      conversationId: string,
      provider?: LocalAiCliProviderId
    ) => Promise<{
      conversationId: string | null
      provider: LocalAiCliProviderId
      projectRoot: string
      nativeSessionId: string
      syncedThroughMessageSeq?: number | null
    } | null>
    upsertConversationExternalCliSession?: (input: {
      conversationId: string
      projectId?: string | null
      provider: LocalAiCliProviderId
      projectRoot: string
      nativeSessionId: string
      title?: string
      syncedThroughMessageSeq?: number | null
    }) => Promise<unknown>
  }

  let cachedModule: Promise<SessionStoreModule | null> | null = null
  const loadStore = (): Promise<SessionStoreModule | null> => {
    if (!cachedModule) {
      cachedModule = import('../../local-ai-cli/session-store')
        .then((mod) => mod as SessionStoreModule)
        .catch(() => null)
    }
    return cachedModule
  }

  return {
    async getForConversation(
      conversationId: string,
      provider: LocalAiCliProviderId
    ): Promise<CliNativeSessionRecord | null> {
      try {
        const mod = await loadStore()
        if (!mod) return null
        const row =
          typeof mod.getExternalCliSessionForConversation === 'function'
            ? await mod.getExternalCliSessionForConversation(conversationId, provider)
            : await mod.getLocalAiCliSessionForConversation(conversationId)
        if (!row || row.provider !== provider || !row.nativeSessionId) return null
        return {
          conversationId,
          provider: row.provider,
          projectRoot: row.projectRoot,
          nativeSessionId: row.nativeSessionId,
          syncedThroughMessageSeq:
            typeof row.syncedThroughMessageSeq === 'number' ? row.syncedThroughMessageSeq : null
        }
      } catch {
        return null
      }
    },
    async upsertForConversation(input): Promise<void> {
      try {
        const mod = await loadStore()
        if (!mod) return
        if (typeof mod.upsertConversationExternalCliSession === 'function') {
          await mod.upsertConversationExternalCliSession({
            conversationId: input.conversationId,
            projectId: input.projectId,
            provider: input.provider,
            projectRoot: input.projectRoot,
            nativeSessionId: input.nativeSessionId,
            title: input.prompt,
            ...(input.syncedThroughMessageSeq !== undefined
              ? { syncedThroughMessageSeq: input.syncedThroughMessageSeq }
              : {})
          })
          return
        }
        await mod.upsertLocalAiCliSession({
          conversationId: input.conversationId,
          projectId: input.projectId,
          provider: input.provider,
          projectRoot: input.projectRoot,
          nativeSessionId: input.nativeSessionId,
          prompt: input.prompt,
          ...(input.syncedThroughMessageSeq !== undefined
            ? { syncedThroughMessageSeq: input.syncedThroughMessageSeq }
            : {})
        })
      } catch {
        // Non-intrusive: persistence errors never break CLI execution.
      }
    }
  }
}

function createDefaultAuditRecorder(): (record: CliAuditRecord) => Promise<void> {
  return async (record) => {
    try {
      const { intelligenceAuditLogger } = await import('../intelligence-audit-logger')
      await intelligenceAuditLogger.log({
        traceId: record.runId,
        timestamp: Date.now(),
        capabilityId: 'agent.external-cli',
        provider: record.provider,
        model: record.model,
        caller: record.caller,
        usage: {
          promptTokens: record.usage.promptTokens,
          completionTokens: record.usage.completionTokens,
          totalTokens: record.usage.totalTokens,
          ...(typeof record.usage.cost === 'number' ? { cost: record.usage.cost } : {})
        },
        ...(typeof record.usage.cost === 'number' ? { estimatedCost: record.usage.cost } : {}),
        latency: record.latencyMs,
        success: record.success,
        ...(record.errorCode ? { error: record.errorCode } : {}),
        metadata: {
          operation: 'external-cli',
          source: record.protocol
        }
      })
    } catch {
      // Non-intrusive: audit logging never interferes with external CLI execution.
    }
  }
}

export class CliAgentRuntimeHost {
  private generation = 0
  private readonly persistentClients = new Map<string, PersistentClientEntry>()
  private readonly startPromises = new Map<string, Promise<PersistentClientEntry>>()
  private readonly clientActiveRuns = new WeakMap<CliRuntimeClient, Set<string>>()
  private readonly retiredClients = new Set<CliRuntimeClient>()
  private readonly ephemeralClients = new Set<CliRuntimeClient>()
  private readonly readyKinds = new Set<CliRuntimeKind>()
  private readonly activeRuns = new Map<string, ActiveCliRun>()
  private readonly sessionToRunId = new Map<string, string>()
  private readonly runWorktrees = new Map<string, WorktreeLease>()
  private readonly runProtocols = new Map<string, CliRuntimeProtocol>()
  private readonly pooledSessions = new Map<string, PooledCliSession>()
  private readonly conversationStates = new Map<string, WorkspaceExternalCliState>()
  private readonly lastConversationMeta = new Map<string, LastConversationMeta>()
  private readonly syncedWatermarkByKey = new Map<
    string,
    { nativeSessionId: string; seq: number }
  >()

  private readonly onEvent?: CliAgentRuntimeHostOptions['onEvent']
  private readonly onRecord?: CliAgentRuntimeHostOptions['onRecord']
  private readonly onWorktreeBound?: CliAgentRuntimeHostOptions['onWorktreeBound']
  private readonly onExternalCliStateChanged?: CliAgentRuntimeHostOptions['onExternalCliStateChanged']
  private readonly onSessionEvicted?: CliAgentRuntimeHostOptions['onSessionEvicted']
  private readonly onAuditRecord: (record: CliAuditRecord) => void | Promise<void>
  private readonly resolveMcpServers?: CliAgentRuntimeHostOptions['resolveMcpServers']
  private readonly onPermissionRequest?: CliAgentRuntimeHostOptions['onPermissionRequest']
  private readonly resolveHerdrCapabilityBridge?: CliAgentRuntimeHostOptions['resolveHerdrCapabilityBridge']
  private readonly resolveClaudePermissionMode?: CliAgentRuntimeHostOptions['resolveClaudePermissionMode']
  private readonly resolveCodexPermissionMode?: CliAgentRuntimeHostOptions['resolveCodexPermissionMode']
  private readonly sessionStore: CliNativeSessionStore | null
  private readonly sessionIdleTtlMs: number
  private readonly maxPersistentCodexClients: number
  private readonly leaseRegistry: NativeSessionLeaseRegistry
  private readonly sanitizeToolOutput: (value: unknown) => unknown
  private readonly worktreeManager: GitWorktreeManager
  private readonly resolveDriver: (kind: CliRuntimeKind) => Promise<CliDriverResolution>
  private readonly collectDynamicSecrets?: () => readonly string[]
  private readonly collectGitStateDigest: (cwd: string) => Promise<string | null>

  constructor(options: CliAgentRuntimeHostOptions = {}) {
    this.onEvent = options.onEvent
    this.onRecord = options.onRecord
    this.onWorktreeBound = options.onWorktreeBound
    this.onExternalCliStateChanged = options.onExternalCliStateChanged
    this.onSessionEvicted = options.onSessionEvicted
    this.onAuditRecord = options.onAuditRecord ?? createDefaultAuditRecorder()
    this.resolveMcpServers = options.resolveMcpServers
    this.onPermissionRequest = options.onPermissionRequest
    this.resolveHerdrCapabilityBridge = options.resolveHerdrCapabilityBridge
    this.resolveClaudePermissionMode = options.resolveClaudePermissionMode
    this.resolveCodexPermissionMode = options.resolveCodexPermissionMode
    this.sessionStore =
      options.sessionStore === undefined ? createDefaultNativeSessionStore() : options.sessionStore
    this.sessionIdleTtlMs =
      typeof options.sessionIdleTtlMs === 'number' && options.sessionIdleTtlMs >= 0
        ? options.sessionIdleTtlMs
        : DEFAULT_SESSION_IDLE_TTL_MS
    this.maxPersistentCodexClients =
      typeof options.maxPersistentCodexClients === 'number' &&
      Number.isInteger(options.maxPersistentCodexClients) &&
      options.maxPersistentCodexClients > 0
        ? options.maxPersistentCodexClients
        : DEFAULT_MAX_PERSISTENT_CODEX_CLIENTS
    this.leaseRegistry = options.leaseRegistry ?? nativeSessionLeaseRegistry
    this.sanitizeToolOutput = options.sanitizeToolOutput ?? defaultSanitizeValue
    this.worktreeManager = options.worktreeManager ?? gitWorktreeManager
    this.resolveDriver = options.resolveDriver ?? resolveCliDriver
    this.collectDynamicSecrets = options.collectDynamicSecrets
    this.collectGitStateDigest = options.collectGitStateDigest ?? collectWorkspaceGitStateDigest
  }

  private watermarkKey(conversationId: string, provider: LocalAiCliProviderId): string {
    return `${conversationId}:${provider}`
  }

  private getSyncedWatermark(
    conversationId: string,
    provider: LocalAiCliProviderId,
    nativeSessionId?: string
  ): number | undefined {
    if (!conversationId || !nativeSessionId) return undefined
    const entry = this.syncedWatermarkByKey.get(this.watermarkKey(conversationId, provider))
    if (!entry || entry.nativeSessionId !== nativeSessionId) return undefined
    return entry.seq
  }

  private recordSyncedWatermark(
    conversationId: string,
    provider: LocalAiCliProviderId,
    nativeSessionId: string,
    seq: number
  ): void {
    if (
      !conversationId ||
      !nativeSessionId ||
      !Number.isInteger(seq) ||
      seq < UNSYNCED_HANDOFF_WATERMARK_SEQ
    ) {
      return
    }
    const key = this.watermarkKey(conversationId, provider)
    const prev = this.syncedWatermarkByKey.get(key)
    const nextSeq = prev && prev.nativeSessionId === nativeSessionId ? Math.max(prev.seq, seq) : seq
    this.syncedWatermarkByKey.delete(key)
    this.syncedWatermarkByKey.set(key, { nativeSessionId, seq: nextSeq })
    while (this.syncedWatermarkByKey.size > MAX_TRACKED_SYNC_WATERMARKS) {
      const oldest = this.syncedWatermarkByKey.keys().next().value
      if (oldest === undefined) break
      this.syncedWatermarkByKey.delete(oldest)
    }
  }

  private setSyncedWatermarkExact(
    conversationId: string,
    provider: LocalAiCliProviderId,
    nativeSessionId: string,
    seq: number
  ): void {
    if (
      !conversationId ||
      !nativeSessionId ||
      !Number.isInteger(seq) ||
      seq < UNSYNCED_HANDOFF_WATERMARK_SEQ
    ) {
      return
    }
    const key = this.watermarkKey(conversationId, provider)
    this.syncedWatermarkByKey.delete(key)
    this.syncedWatermarkByKey.set(key, { nativeSessionId, seq })
    while (this.syncedWatermarkByKey.size > MAX_TRACKED_SYNC_WATERMARKS) {
      const oldest = this.syncedWatermarkByKey.keys().next().value
      if (oldest === undefined) break
      this.syncedWatermarkByKey.delete(oldest)
    }
  }

  private clearSyncedWatermark(conversationId: string, provider?: LocalAiCliProviderId): void {
    if (!conversationId) return
    if (provider) {
      this.syncedWatermarkByKey.delete(this.watermarkKey(conversationId, provider))
      return
    }
    const prefix = `${conversationId}:`
    for (const key of Array.from(this.syncedWatermarkByKey.keys())) {
      if (key.startsWith(prefix)) {
        this.syncedWatermarkByKey.delete(key)
      }
    }
  }

  private poolKey(conversationId: string, kind: CliRuntimeKind): string {
    return `${conversationId}:${kind}`
  }

  private persistentClientSlotKey(
    kind: CliRuntimeKind,
    protocol: CliRuntimeProtocol,
    mcpFingerprint: string
  ): string {
    return protocol === 'codex-app-server' ? `${kind}:${mcpFingerprint}` : kind
  }

  private notifySessionEvicted(
    conversationId: string,
    kind: CliRuntimeKind,
    reason: string,
    info?: { mcpFingerprint?: string }
  ): void {
    if (!conversationId || !this.onSessionEvicted) return
    try {
      this.onSessionEvicted(conversationId, kind, reason, info)
    } catch {
      // Eviction listener failure must never disturb CLI session cleanup.
    }
  }

  private hasPooledSessionsForClient(client: CliRuntimeClient): boolean {
    for (const entry of this.pooledSessions.values()) {
      if (entry.client === client) return true
    }
    return false
  }

  private hasActiveRunsForClient(client: CliRuntimeClient): boolean {
    const runs = this.clientActiveRuns.get(client)
    return Boolean(runs && runs.size > 0)
  }

  private pruneIdleCodexClients(
    excludeSlotKey?: string,
    options?: { enforceCap?: boolean; onlyScoped?: boolean }
  ): void {
    const codexEntries: Array<[string, PersistentClientEntry]> = []
    for (const [slotKey, entry] of Array.from(this.persistentClients.entries())) {
      if (entry.protocol !== 'codex-app-server') continue
      if (typeof entry.client.isClosed === 'function' && entry.client.isClosed()) {
        this.persistentClients.delete(slotKey)
        continue
      }
      codexEntries.push([slotKey, entry])
    }

    for (const [slotKey, entry] of codexEntries) {
      if (excludeSlotKey && slotKey === excludeSlotKey) continue
      if (options?.onlyScoped && !entry.hasMcpConfig) continue
      if (
        this.hasActiveRunsForClient(entry.client) ||
        this.hasPooledSessionsForClient(entry.client)
      ) {
        continue
      }
      this.persistentClients.delete(slotKey)
      this.retireClient(entry.client)
    }

    if (!options?.enforceCap) return

    const remaining = Array.from(this.persistentClients.entries())
      .filter(([, entry]) => entry.protocol === 'codex-app-server')
      .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt)

    let excess = remaining.length - this.maxPersistentCodexClients
    for (const [slotKey, entry] of remaining) {
      if (excess <= 0) break
      if (excludeSlotKey && slotKey === excludeSlotKey) continue
      if (this.hasActiveRunsForClient(entry.client)) continue
      this.persistentClients.delete(slotKey)
      this.retireClient(entry.client)
      excess -= 1
    }
  }

  hasPooledSession(conversationId: string, kind?: CliRuntimeKind): boolean {
    const normalizedId = conversationId.trim()
    if (!normalizedId) return false
    if (kind) {
      const entry = this.pooledSessions.get(this.poolKey(normalizedId, kind))
      return Boolean(
        entry && !(typeof entry.client.isClosed === 'function' && entry.client.isClosed())
      )
    }
    for (const entry of this.pooledSessions.values()) {
      if (
        entry.conversationId === normalizedId &&
        !(typeof entry.client.isClosed === 'function' && entry.client.isClosed())
      ) {
        return true
      }
    }
    return false
  }

  private isPersistentEntryReady(kind: CliRuntimeKind): boolean {
    let foundOpen = false
    for (const [slotKey, entry] of Array.from(this.persistentClients.entries())) {
      if (entry.kind !== kind) continue
      if (typeof entry.client.isClosed === 'function' && entry.client.isClosed()) {
        this.persistentClients.delete(slotKey)
        continue
      }
      foundOpen = true
    }
    return foundOpen
  }

  isReady(kind?: CliRuntimeKind): boolean {
    if (kind) {
      return this.isPersistentEntryReady(kind) || this.readyKinds.has(kind)
    }
    for (const [slotKey, entry] of Array.from(this.persistentClients.entries())) {
      if (typeof entry.client.isClosed === 'function' && entry.client.isClosed()) {
        this.persistentClients.delete(slotKey)
        continue
      }
      return true
    }
    return this.readyKinds.size > 0
  }

  isRunActive(runId: string): boolean {
    return this.activeRuns.has(runId)
  }

  getRunProtocol(runId: string): CliRuntimeProtocol | undefined {
    return this.runProtocols.get(runId)
  }

  getExternalCliState(conversationId: string): WorkspaceExternalCliState | null {
    return this.conversationStates.get(conversationId) ?? null
  }

  /**
   * Read-only snapshot of live steering, HTTP MCP readiness & model capabilities discovered
   * across active/pooled external CLI sessions and handshaked clients, scoped per
   * `(kind, protocol)` so sessions on different protocols never overwrite each other.
   */
  getLiveCliCapabilitiesByKind(): Partial<Record<CliRuntimeKind, LiveCliKindCapabilitySnapshot>> {
    const byKindProtocol = new Map<
      CliRuntimeKind,
      Map<CliRuntimeProtocol, LiveCliProtocolCapabilitySnapshot>
    >()

    const ensureProtocolBucket = (
      kind: CliRuntimeKind,
      protocol: CliRuntimeProtocol
    ): LiveCliProtocolCapabilitySnapshot => {
      let protocolMap = byKindProtocol.get(kind)
      if (!protocolMap) {
        protocolMap = new Map()
        byKindProtocol.set(kind, protocolMap)
      }
      let bucket = protocolMap.get(protocol)
      if (!bucket) {
        const defaultHttpStatus: AcpHttpMcpSupportStatus =
          protocol === 'codex-app-server' || protocol === 'claude-stream-json'
            ? 'supported'
            : 'unknown'
        bucket = {
          kind,
          protocol,
          readinessStage: 'binary_found',
          httpMcpStatus: defaultHttpStatus,
          ...(defaultHttpStatus === 'supported' ? { supportsHttpMcp: true } : {}),
          models: []
        }
        protocolMap.set(protocol, bucket)
      }
      return bucket
    }

    const upgradeReadiness = (
      bucket: LiveCliProtocolCapabilitySnapshot,
      stage: CliCapabilityReadinessStage
    ): void => {
      if (READINESS_STAGE_RANK[stage] > READINESS_STAGE_RANK[bucket.readinessStage]) {
        bucket.readinessStage = stage
      }
    }

    const mergeHttpStatus = (
      bucket: LiveCliProtocolCapabilitySnapshot,
      status: AcpHttpMcpSupportStatus
    ): void => {
      if (status === 'supported') {
        bucket.httpMcpStatus = 'supported'
        bucket.supportsHttpMcp = true
        upgradeReadiness(bucket, 'http_mcp_ready')
      } else if (status === 'unsupported') {
        if (bucket.httpMcpStatus !== 'supported') {
          bucket.httpMcpStatus = 'unsupported'
          bucket.supportsHttpMcp = false
        }
        upgradeReadiness(bucket, 'handshake_ok')
      } else {
        upgradeReadiness(bucket, 'handshake_ok')
      }
    }

    const mergeSteering = (
      bucket: LiveCliProtocolCapabilitySnapshot,
      supportsSteering: boolean | undefined
    ): void => {
      if (typeof supportsSteering !== 'boolean') return
      if (supportsSteering) {
        bucket.supportsSteering = true
      } else if (bucket.supportsSteering === undefined) {
        bucket.supportsSteering = false
      }
    }

    const mergeModelsFromConfigOptions = (
      bucket: LiveCliProtocolCapabilitySnapshot,
      configOptions: readonly AcpConfigOption[] | undefined
    ): void => {
      if (!Array.isArray(configOptions)) return
      for (const option of configOptions) {
        const isModelOption =
          option.category === 'model' || option.id.toLowerCase().includes('model')
        if (!isModelOption || !Array.isArray(option.options)) continue
        for (const choice of option.options) {
          const value = typeof choice.value === 'string' ? choice.value.trim() : ''
          if (value && !bucket.models.includes(value)) {
            bucket.models.push(value)
          }
        }
      }
    }

    for (const entry of this.persistentClients.values()) {
      if (typeof entry.client.isClosed === 'function' && entry.client.isClosed()) continue
      const bucket = ensureProtocolBucket(entry.kind, entry.protocol)
      mergeHttpStatus(bucket, resolveClientHttpMcpStatus(entry.protocol, entry.client))
      const clientSteering = (entry.client as { supportsSteering?: unknown }).supportsSteering
      if (typeof clientSteering === 'boolean') {
        mergeSteering(bucket, clientSteering)
      }
    }

    for (const entry of this.pooledSessions.values()) {
      if (typeof entry.client.isClosed === 'function' && entry.client.isClosed()) continue
      const bucket = ensureProtocolBucket(entry.kind, entry.protocol)
      mergeHttpStatus(bucket, resolveClientHttpMcpStatus(entry.protocol, entry.client))
      mergeSteering(bucket, entry.supportsSteering)
      mergeModelsFromConfigOptions(bucket, entry.configOptions)
    }

    for (const run of this.activeRuns.values()) {
      if (typeof run.client.isClosed === 'function' && run.client.isClosed()) continue
      const bucket = ensureProtocolBucket(run.kind, run.protocol)
      mergeHttpStatus(bucket, resolveClientHttpMcpStatus(run.protocol, run.client))
      mergeSteering(bucket, Boolean(run.session.supportsSteering))
      mergeModelsFromConfigOptions(bucket, readSessionConfigOptions(run.session))
    }

    // Cached conversation state may enrich discovered model lists on an already-live
    // client/session bucket, but never promotes a closed/inactive executor to live readiness.
    for (const state of this.conversationStates.values()) {
      if (!(state.kind in CLI_DRIVER_REGISTRY)) continue
      const kind = state.kind as CliRuntimeKind
      const protocol = state.protocol as CliRuntimeProtocol
      if (
        protocol !== 'acp' &&
        protocol !== 'codex-app-server' &&
        protocol !== 'claude-stream-json'
      ) {
        continue
      }
      const existingBucket = byKindProtocol.get(kind)?.get(protocol)
      if (!existingBucket) continue
      mergeModelsFromConfigOptions(existingBucket, state.configOptions)
    }

    const result: Partial<Record<CliRuntimeKind, LiveCliKindCapabilitySnapshot>> = {}
    for (const [kind, protocolMap] of byKindProtocol.entries()) {
      const snapshots = Array.from(protocolMap.values())
      if (snapshots.length === 0) continue

      const primary = snapshots.reduce((best, candidate) => {
        const bestRank = READINESS_STAGE_RANK[best.readinessStage]
        const candRank = READINESS_STAGE_RANK[candidate.readinessStage]
        if (candRank !== bestRank) return candRank > bestRank ? candidate : best
        if (candidate.supportsSteering && !best.supportsSteering) return candidate
        return best
      })

      const mergedModels: string[] = []
      const byProtocol: Partial<Record<CliRuntimeProtocol, LiveCliProtocolCapabilitySnapshot>> = {}
      for (const snap of snapshots) {
        byProtocol[snap.protocol] = { ...snap, models: [...snap.models] }
        for (const model of snap.models) {
          if (!mergedModels.includes(model)) {
            mergedModels.push(model)
          }
        }
      }

      result[kind] = {
        protocol: primary.protocol,
        readinessStage: primary.readinessStage,
        ...(typeof primary.supportsSteering === 'boolean'
          ? { supportsSteering: primary.supportsSteering }
          : {}),
        ...(typeof primary.supportsHttpMcp === 'boolean'
          ? { supportsHttpMcp: primary.supportsHttpMcp }
          : {}),
        httpMcpStatus: primary.httpMcpStatus,
        models: mergedModels,
        byProtocol
      }
    }

    return result
  }

  getConversationSessionMeta(conversationId: string): LastConversationMeta | null {
    for (const entry of this.pooledSessions.values()) {
      if (entry.conversationId === conversationId) {
        return {
          kind: entry.kind,
          protocol: entry.protocol,
          cwd: entry.cwd,
          ...(entry.nativeSessionId ? { nativeSessionId: entry.nativeSessionId } : {})
        }
      }
    }
    return this.lastConversationMeta.get(conversationId) ?? null
  }

  private recordConversationState(
    conversationId: string,
    state: WorkspaceExternalCliState,
    runId?: string
  ): void {
    if (!conversationId) return
    this.conversationStates.set(conversationId, state)
    while (this.conversationStates.size > MAX_TRACKED_CONVERSATION_STATES) {
      const oldest = this.conversationStates.keys().next().value
      if (oldest === undefined) break
      this.conversationStates.delete(oldest)
    }
    this.onExternalCliStateChanged?.(conversationId, state)
    if (runId) {
      void this.onEvent?.({
        runId,
        type: 'external_cli_state',
        level: 'info',
        payload: { state: state as unknown as Record<string, unknown> }
      })
    }
  }

  private updatePendingPermission(
    conversationId: string,
    runId: string,
    pendingPermission: WorkspaceExternalCliPendingPermission | null
  ): void {
    if (!conversationId) return
    const current = this.conversationStates.get(conversationId)
    if (!current) return
    const next: WorkspaceExternalCliState = {
      ...current,
      pendingPermission,
      updatedAt: Date.now()
    }
    this.recordConversationState(conversationId, next, runId)
  }

  private findLiveSessionForConversation(
    conversationId: string
  ): { session: ExtendedCliRuntimeSession; pooled?: PooledCliSession; run?: ActiveCliRun } | null {
    for (const run of this.activeRuns.values()) {
      if (run.conversationId === conversationId) {
        return {
          session: run.session,
          pooled: this.pooledSessions.get(this.poolKey(conversationId, run.kind)),
          run
        }
      }
    }
    for (const entry of this.pooledSessions.values()) {
      if (
        entry.conversationId === conversationId &&
        !(typeof entry.client.isClosed === 'function' && entry.client.isClosed())
      ) {
        return { session: entry.session, pooled: entry }
      }
    }
    return null
  }

  async setExternalCliConfigOption(
    conversationId: string,
    configId: string,
    value: string | boolean
  ): Promise<WorkspaceExternalCliState> {
    const live = this.findLiveSessionForConversation(conversationId)
    if (!live) {
      throw new Error('EXTERNAL_CLI_SESSION_INACTIVE')
    }
    const { session, pooled, run } = live
    let updatedOptions: AcpConfigOption[] | undefined
    if (typeof session.setConfigOption === 'function') {
      const result = await session.setConfigOption(configId, value)
      if (Array.isArray(result)) {
        updatedOptions = result
      }
    } else if (
      configId === 'model' &&
      typeof value === 'string' &&
      typeof session.setModel === 'function'
    ) {
      await session.setModel(value)
    } else {
      throw new Error('EXTERNAL_CLI_CONFIG_UNSUPPORTED')
    }

    const nextOptions = updatedOptions ?? readSessionConfigOptions(session)
    if (pooled) {
      pooled.configOptions = nextOptions
      pooled.lastUsedAt = Date.now()
      if (!pooled.inUse) this.armIdleTimer(pooled)
    }
    const current = this.conversationStates.get(conversationId)
    const nextState: WorkspaceExternalCliState = {
      kind: current?.kind ?? pooled?.kind ?? run?.kind ?? 'omp',
      protocol: current?.protocol ?? pooled?.protocol ?? run?.protocol ?? 'acp',
      hasAcpAdapter: (current?.protocol ?? pooled?.protocol ?? run?.protocol) === 'acp',
      supportsSteering:
        current?.supportsSteering ?? Boolean(session.supportsSteering ?? pooled?.supportsSteering),
      sessionActive: true,
      ...(current?.nativeSessionId ? { nativeSessionId: current.nativeSessionId } : {}),
      configOptions: nextOptions,
      ...(current?.modes ? { modes: current.modes } : {}),
      availableCommands: current?.availableCommands ?? readSessionAvailableCommands(session),
      ...(current?.plan ? { plan: current.plan } : {}),
      ...(current?.pendingPermission !== undefined
        ? { pendingPermission: current.pendingPermission }
        : {}),
      updatedAt: Date.now()
    }
    this.recordConversationState(conversationId, nextState, run?.runId)
    return nextState
  }

  async setExternalCliMode(
    conversationId: string,
    modeId: string
  ): Promise<WorkspaceExternalCliState> {
    const live = this.findLiveSessionForConversation(conversationId)
    if (!live) {
      throw new Error('EXTERNAL_CLI_SESSION_INACTIVE')
    }
    const { session, pooled, run } = live
    if (typeof session.setMode === 'function') {
      await session.setMode(modeId)
    } else if (typeof session.setConfigOption === 'function') {
      await session.setConfigOption('mode', modeId)
    } else {
      throw new Error('EXTERNAL_CLI_MODE_UNSUPPORTED')
    }

    const current = this.conversationStates.get(conversationId)
    const sessionModes = readSessionModes(session)
    const nextModes: AcpSessionModeState = {
      availableModes: sessionModes?.availableModes ?? current?.modes?.availableModes ?? [],
      currentModeId: sessionModes?.currentModeId ?? modeId
    }
    if (pooled) {
      pooled.modes = nextModes
      pooled.lastUsedAt = Date.now()
      if (!pooled.inUse) this.armIdleTimer(pooled)
    }
    const nextState: WorkspaceExternalCliState = {
      kind: current?.kind ?? pooled?.kind ?? run?.kind ?? 'omp',
      protocol: current?.protocol ?? pooled?.protocol ?? run?.protocol ?? 'acp',
      hasAcpAdapter: (current?.protocol ?? pooled?.protocol ?? run?.protocol) === 'acp',
      supportsSteering:
        current?.supportsSteering ?? Boolean(session.supportsSteering ?? pooled?.supportsSteering),
      sessionActive: true,
      ...(current?.nativeSessionId ? { nativeSessionId: current.nativeSessionId } : {}),
      configOptions: readSessionConfigOptions(session).length
        ? readSessionConfigOptions(session)
        : (current?.configOptions ?? []),
      modes: nextModes,
      availableCommands: current?.availableCommands ?? readSessionAvailableCommands(session),
      ...(current?.plan ? { plan: current.plan } : {}),
      ...(current?.pendingPermission !== undefined
        ? { pendingPermission: current.pendingPermission }
        : {}),
      updatedAt: Date.now()
    }
    this.recordConversationState(conversationId, nextState, run?.runId)
    return nextState
  }

  private armIdleTimer(entry: PooledCliSession): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
    if (this.sessionIdleTtlMs <= 0) return
    entry.idleTimer = setTimeout(() => {
      void this.evictPooledEntry(entry, 'idle_ttl')
    }, this.sessionIdleTtlMs)
    entry.idleTimer.unref?.()
  }

  private clearIdleTimer(entry: PooledCliSession): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
  }

  private async evictPooledEntry(entry: PooledCliSession, reason: string): Promise<void> {
    if (entry.inUse) return
    if (this.pooledSessions.get(entry.key) !== entry) return
    this.clearIdleTimer(entry)
    this.pooledSessions.delete(entry.key)
    cliHostLog.debug(`Evicting pooled ${entry.kind} session`, {
      meta: { conversationId: entry.conversationId, reason }
    })
    await entry.session.close().catch(() => undefined)
    if (entry.ownsClient) {
      this.ephemeralClients.delete(entry.client)
      await entry.client.close().catch(() => undefined)
    } else if (entry.protocol === 'codex-app-server') {
      this.pruneIdleCodexClients(undefined, { onlyScoped: true })
    }
    const state = this.conversationStates.get(entry.conversationId)
    if (state && state.kind === entry.kind) {
      this.recordConversationState(entry.conversationId, {
        ...state,
        sessionActive: false,
        pendingPermission: null,
        updatedAt: Date.now()
      })
    }
    this.notifySessionEvicted(entry.conversationId, entry.kind, reason, {
      mcpFingerprint: entry.mcpFingerprint
    })
  }

  private purgePooledSessionsForClient(client: CliRuntimeClient): void {
    for (const [key, entry] of Array.from(this.pooledSessions.entries())) {
      if (entry.client !== client) continue
      this.clearIdleTimer(entry)
      this.pooledSessions.delete(key)
      const state = this.conversationStates.get(entry.conversationId)
      if (state && state.kind === entry.kind) {
        this.recordConversationState(entry.conversationId, {
          ...state,
          sessionActive: false,
          pendingPermission: null,
          updatedAt: Date.now()
        })
      }
      this.notifySessionEvicted(entry.conversationId, entry.kind, 'client_closed', {
        mcpFingerprint: entry.mcpFingerprint
      })
    }
  }

  /**
   * Atomically cancels any active run and closes pooled headless sessions for `conversationId`.
   * Required for Orca-style mutual-exclusion handoff to Herdr/PTY and conversation deletion.
   */
  async closeConversationSession(
    conversationId: string,
    kind?: CliRuntimeKind
  ): Promise<ClosedCliConversationSession | null> {
    const activeMatching = Array.from(this.activeRuns.values()).filter(
      (run) => run.conversationId === conversationId && (!kind || run.kind === kind)
    )
    let closedInfo: ClosedCliConversationSession | null = null

    for (const run of activeMatching) {
      const nativeSessionId = getSessionNativeId(run.session)
      closedInfo = {
        conversationId,
        kind: run.kind,
        protocol: run.protocol,
        cwd: this.lastConversationMeta.get(conversationId)?.cwd ?? run.payload.run.cwd,
        ...(nativeSessionId ? { nativeSessionId } : {})
      }
      this.cancel(run.runId)
      await run.donePromise.catch(() => undefined)
    }

    const matchingEntries = Array.from(this.pooledSessions.values()).filter(
      (entry) => entry.conversationId === conversationId && (!kind || entry.kind === kind)
    )
    for (const entry of matchingEntries) {
      this.clearIdleTimer(entry)
      this.pooledSessions.delete(entry.key)
      const nativeSessionId = entry.nativeSessionId || getSessionNativeId(entry.session)
      closedInfo = {
        conversationId,
        kind: entry.kind,
        protocol: entry.protocol,
        cwd: entry.cwd,
        ...(nativeSessionId ? { nativeSessionId } : {})
      }
      await entry.session.close().catch(() => undefined)
      if (entry.ownsClient) {
        this.ephemeralClients.delete(entry.client)
        await entry.client.close().catch(() => undefined)
      } else if (entry.protocol === 'codex-app-server') {
        this.pruneIdleCodexClients(undefined, { onlyScoped: true })
      }
      this.notifySessionEvicted(entry.conversationId, entry.kind, 'conversation_closed', {
        mcpFingerprint: entry.mcpFingerprint
      })
    }

    if (!closedInfo) {
      const last = this.lastConversationMeta.get(conversationId)
      if (last && (!kind || last.kind === kind)) {
        closedInfo = {
          conversationId,
          kind: last.kind,
          protocol: last.protocol,
          cwd: last.cwd,
          ...(last.nativeSessionId ? { nativeSessionId: last.nativeSessionId } : {})
        }
      }
    }

    const state = this.conversationStates.get(conversationId)
    if (state && (!kind || state.kind === kind)) {
      this.recordConversationState(conversationId, {
        ...state,
        sessionActive: false,
        pendingPermission: null,
        updatedAt: Date.now()
      })
    }

    if (kind) {
      this.clearSyncedWatermark(conversationId, localAiCliProviderForKind(kind))
    } else {
      this.clearSyncedWatermark(conversationId)
    }

    return closedInfo
  }

  private recordRunProtocol(runId: string, protocol: CliRuntimeProtocol): void {
    this.runProtocols.set(runId, protocol)
    while (this.runProtocols.size > MAX_TRACKED_RUN_PROTOCOLS) {
      const oldest = this.runProtocols.keys().next().value
      if (oldest === undefined) break
      this.runProtocols.delete(oldest)
    }
  }

  getRunWorktreeLease(runId: string): WorktreeLease | undefined {
    const lease = this.runWorktrees.get(runId)
    if (!lease) return undefined
    const current = this.worktreeManager.getLease(lease.worktreeId)
    if (!current) {
      this.runWorktrees.delete(runId)
      return undefined
    }
    return current
  }

  async getRunWorktreeDiff(
    runId: string,
    options?: { maxBytes?: number }
  ): Promise<WorktreeDiffResult | null> {
    const lease = this.getRunWorktreeLease(runId)
    if (!lease) return null
    return await this.worktreeManager.getWorktreeDiff(lease.worktreeId, options)
  }

  async releaseRunWorktree(
    runId: string,
    options?: ReleaseWorktreeOptions
  ): Promise<ReleaseWorktreeResult | null> {
    const lease = this.getRunWorktreeLease(runId)
    if (!lease) return null
    if (this.activeRuns.has(runId) && options?.force !== true) {
      throw new Error(`WORKTREE_RUN_ACTIVE: Cannot release worktree while run ${runId} is active`)
    }
    const result = await this.worktreeManager.releaseWorktree(lease.worktreeId, options)
    if (result.removed) {
      this.runWorktrees.delete(runId)
    }
    return result
  }

  private retainClientForRun(client: CliRuntimeClient, runId: string): void {
    let runs = this.clientActiveRuns.get(client)
    if (!runs) {
      runs = new Set<string>()
      this.clientActiveRuns.set(client, runs)
    }
    runs.add(runId)
  }

  private async releaseClientForRun(client: CliRuntimeClient, runId: string): Promise<void> {
    const runs = this.clientActiveRuns.get(client)
    if (runs) {
      runs.delete(runId)
    }
    if (this.retiredClients.has(client) && (!runs || runs.size === 0)) {
      this.retiredClients.delete(client)
      await client.close().catch(() => undefined)
    }
  }

  private retireClient(client: CliRuntimeClient): void {
    this.purgePooledSessionsForClient(client)
    const runs = this.clientActiveRuns.get(client)
    if (!runs || runs.size === 0) {
      void client.close().catch(() => undefined)
      return
    }
    this.retiredClients.add(client)
  }

  async start(
    kind: CliRuntimeKind,
    options?: {
      mcpServers?: AcpMcpServerConfig[]
      strictMcpServers?: boolean
      clientCapabilities?: AcpClientCapabilities
    }
  ): Promise<void> {
    const startGen = this.generation
    const driver = await this.resolveDriver(kind)
    if (this.generation !== startGen) {
      throw createRunInterruptedError()
    }
    if (driver.protocol === 'claude-stream-json') {
      this.readyKinds.add('claude')
      return
    }
    await this.ensurePersistentClient(driver, {
      mcpServers: options?.mcpServers ?? [],
      strictMcpServers: options?.strictMcpServers === true,
      ...(options?.clientCapabilities ? { clientCapabilities: options.clientCapabilities } : {})
    })
  }

  private async ensurePersistentClient(
    driver: CliDriverResolution,
    options: {
      mcpServers: AcpMcpServerConfig[]
      strictMcpServers: boolean
      clientCapabilities?: AcpClientCapabilities
    }
  ): Promise<PersistentClientEntry> {
    const driverArgs = driver.args ? [...driver.args] : []
    const argsKey = JSON.stringify(driverArgs)
    const mcpFingerprint =
      driver.protocol === 'codex-app-server'
        ? computeMcpFingerprint(options.mcpServers, options.strictMcpServers)
        : ''
    const hasMcpConfig =
      driver.protocol === 'codex-app-server' &&
      (options.mcpServers.length > 0 || options.strictMcpServers)
    const hasHerdrCapabilities = Boolean(options.clientCapabilities)
    const slotKey = this.persistentClientSlotKey(driver.kind, driver.protocol, mcpFingerprint)

    const existing = this.persistentClients.get(slotKey)
    if (
      existing &&
      !(typeof existing.client.isClosed === 'function' && existing.client.isClosed()) &&
      existing.protocol === driver.protocol &&
      existing.executablePath === driver.executablePath &&
      existing.argsKey === argsKey &&
      existing.mcpFingerprint === mcpFingerprint &&
      existing.hasHerdrCapabilities === hasHerdrCapabilities
    ) {
      existing.lastUsedAt = Date.now()
      return existing
    }

    const flightKey = `${slotKey}:${driver.protocol}:${driver.executablePath}:${argsKey}:${hasHerdrCapabilities ? 'herdr' : 'plain'}`
    const inFlight = this.startPromises.get(flightKey)
    if (inFlight) return inFlight

    const startGen = this.generation
    const promise = (async (): Promise<PersistentClientEntry> => {
      cliHostLog.info(`Starting ${driver.kind} (${driver.protocol}) CLI runtime client`)
      const env = withExecutableDirOnPath(process.env, driver.executablePath)
      let spawned: CliRuntimeClient

      if (driver.kind === 'omp') {
        spawned = await OmpAcpClient.spawn({
          executablePath: driver.executablePath,
          ...(driverArgs.length > 0 ? { args: driverArgs } : {}),
          env,
          ...(options.clientCapabilities ? { clientCapabilities: options.clientCapabilities } : {}),
          onRequest: (method, params) => this.handleAcpServerRequest('omp', method, params)
        })
      } else if (driver.protocol === 'acp') {
        spawned = await AcpClient.spawn({
          executablePath: driver.executablePath,
          args: driverArgs,
          env,
          label: driver.adapterName,
          ...(options.clientCapabilities ? { clientCapabilities: options.clientCapabilities } : {}),
          onRequest: (method, params) => this.handleAcpServerRequest(driver.kind, method, params)
        })
      } else {
        spawned = await CodexAppServerClient.spawn({
          executablePath: driver.executablePath,
          env,
          ...(options.mcpServers.length > 0 ? { mcpServers: options.mcpServers } : {}),
          ...(options.strictMcpServers ? { strictMcpServers: true } : {}),
          onPermission: (req) =>
            this.handleDirectPermissionRequest('codex', 'codex-app-server', req)
        })
      }

      if (this.generation !== startGen) {
        await spawned.close().catch(() => undefined)
        throw createRunInterruptedError()
      }

      const entry: PersistentClientEntry = {
        slotKey,
        kind: driver.kind,
        protocol: driver.protocol,
        executablePath: driver.executablePath,
        argsKey,
        mcpFingerprint,
        hasMcpConfig,
        hasHerdrCapabilities,
        lastUsedAt: Date.now(),
        client: spawned
      }

      if (typeof spawned.on === 'function') {
        spawned.on('close', () => {
          if (this.persistentClients.get(slotKey)?.client === spawned) {
            this.persistentClients.delete(slotKey)
          }
          this.retiredClients.delete(spawned)
          this.purgePooledSessionsForClient(spawned)
        })
      }

      const previous = this.persistentClients.get(slotKey)
      this.persistentClients.set(slotKey, entry)
      if (previous && previous.client !== spawned) {
        this.retireClient(previous.client)
      }
      if (driver.protocol === 'codex-app-server') {
        this.pruneIdleCodexClients(slotKey, { enforceCap: true })
      }

      cliHostLog.info(`${driver.kind} (${driver.protocol}) CLI runtime client initialized`, {
        meta: {
          agentName: spawned.agentInfo?.name,
          agentVersion: spawned.agentInfo?.version
        }
      })
      return entry
    })().finally(() => {
      if (this.startPromises.get(flightKey) === promise) {
        this.startPromises.delete(flightKey)
      }
    })

    this.startPromises.set(flightKey, promise)
    return promise
  }

  async stop(): Promise<void> {
    this.generation += 1
    this.readyKinds.clear()

    const runs = Array.from(this.activeRuns.values())
    for (const run of runs) {
      run.interrupted = true
      run.controller.abort()
      run.herdrBridge?.dispose()
      void run.session.cancel().catch(() => undefined)
      void run.session.close().catch(() => undefined)
    }
    this.activeRuns.clear()
    this.sessionToRunId.clear()

    const pooledEntries = Array.from(this.pooledSessions.values())
    this.pooledSessions.clear()
    this.syncedWatermarkByKey.clear()
    const clientsToClose = new Set<CliRuntimeClient>()

    for (const entry of pooledEntries) {
      this.clearIdleTimer(entry)
      void entry.session.close().catch(() => undefined)
      if (entry.ownsClient) {
        clientsToClose.add(entry.client)
      }
      this.notifySessionEvicted(entry.conversationId, entry.kind, 'host_stop', {
        mcpFingerprint: entry.mcpFingerprint
      })
    }

    for (const entry of this.persistentClients.values()) {
      clientsToClose.add(entry.client)
    }
    this.persistentClients.clear()

    for (const client of this.retiredClients) {
      clientsToClose.add(client)
    }
    this.retiredClients.clear()

    for (const client of this.ephemeralClients) {
      clientsToClose.add(client)
    }
    this.ephemeralClients.clear()

    if (clientsToClose.size > 0) {
      await Promise.allSettled(Array.from(clientsToClose).map((client) => client.close()))
    }

    if (this.startPromises.size > 0) {
      await Promise.allSettled(Array.from(this.startPromises.values()))
      const lateClients = new Set<CliRuntimeClient>()
      for (const entry of this.persistentClients.values()) {
        lateClients.add(entry.client)
      }
      this.persistentClients.clear()
      for (const client of this.retiredClients) {
        lateClients.add(client)
      }
      this.retiredClients.clear()
      if (lateClients.size > 0) {
        await Promise.allSettled(Array.from(lateClients).map((client) => client.close()))
      }
    }
  }

  private async handleHerdrCapabilityRequest(
    kind: CliRuntimeKind,
    method: string,
    params: unknown
  ): Promise<unknown> {
    const record = params && typeof params === 'object' ? (params as Record<string, unknown>) : null
    const sessionId = typeof record?.sessionId === 'string' ? record.sessionId : ''
    const runId = sessionId ? this.sessionToRunId.get(sessionId) : undefined
    const activeRun = runId ? this.activeRuns.get(runId) : undefined
    if (!activeRun || activeRun.controller.signal.aborted || !activeRun.herdrBridge) {
      throw new Error('HERDR_ACP_BRIDGE_UNAVAILABLE')
    }

    // Enforce terminal ownership BEFORE prompting for permission so foreign IDs fail immediately.
    if (
      method === 'terminal/output' ||
      method === 'terminal/wait_for_exit' ||
      method === 'terminal/kill' ||
      method === 'terminal/release'
    ) {
      if (!activeRun.herdrBridge.hasOwnedTerminal(record?.terminalId)) {
        throw new Error('HERDR_ACP_TERMINAL_FORBIDDEN')
      }
    }

    if (isHerdrAcpMutatingMethod(method)) {
      if (!this.onPermissionRequest) {
        throw new Error('HERDR_ACP_PERMISSION_DENIED')
      }
      const risk = method === 'fs/write_text_file' ? 'write' : 'execute'
      let approved = false
      try {
        const decision = await this.onPermissionRequest(
          {
            sessionId,
            protocol: 'acp',
            toolCallId: `herdr-acp:${method}:${Date.now()}`,
            toolName: method,
            kind: method === 'fs/write_text_file' ? 'edit' : 'execute',
            riskHint: risk,
            summary: method,
            input: params,
            acpOptions: [...CAPABILITY_PERMISSION_OPTIONS],
            raw: params
          },
          {
            runId: activeRun.runId,
            kind,
            protocol: 'acp',
            payload: activeRun.payload,
            workspace: activeRun.workspace,
            signal: activeRun.controller.signal
          }
        )
        approved = decision.approved === true && !decision.cancelled
      } catch {
        approved = false
      }
      if (!approved || activeRun.controller.signal.aborted) {
        throw new Error('HERDR_ACP_PERMISSION_DENIED')
      }
    }

    return await activeRun.herdrBridge.handleServerRequest(method, params, {
      signal: activeRun.controller.signal
    })
  }

  private async handleAcpServerRequest(
    kind: CliRuntimeKind,
    method: string,
    params: unknown
  ): Promise<unknown> {
    if (isHerdrAcpCapabilityMethod(method)) {
      return await this.handleHerdrCapabilityRequest(kind, method, params)
    }
    if (method !== 'session/request_permission') {
      throw new Error(`Unsupported ACP client request: ${method}`)
    }
    const requestParams =
      params && typeof params === 'object' ? (params as AcpPermissionRequestParams) : null
    const options = Array.isArray(requestParams?.options) ? requestParams.options : []
    const rejectFallback = (): AcpPermissionRequestResult => {
      const reject = pickPermissionOption(options, ['reject_once', 'reject_always'])
      return reject
        ? { outcome: { outcome: 'selected', optionId: reject.optionId } }
        : { outcome: { outcome: 'cancelled' } }
    }

    const sessionId = typeof requestParams?.sessionId === 'string' ? requestParams.sessionId : ''
    const runId = sessionId ? this.sessionToRunId.get(sessionId) : undefined
    const activeRun = runId ? this.activeRuns.get(runId) : undefined
    if (!requestParams || !activeRun || activeRun.controller.signal.aborted) {
      return { outcome: { outcome: 'cancelled' } } satisfies AcpPermissionRequestResult
    }
    if (!this.onPermissionRequest) {
      return { outcome: { outcome: 'cancelled' } } satisfies AcpPermissionRequestResult
    }

    const toolName =
      typeof requestParams.toolCall?.title === 'string' && requestParams.toolCall.title.trim()
        ? requestParams.toolCall.title.trim()
        : typeof requestParams.toolCall?.kind === 'string' && requestParams.toolCall.kind.trim()
          ? requestParams.toolCall.kind.trim()
          : `${kind}.tool`
    const risk = resolveCliPermissionRisk(requestParams.toolCall?.kind, undefined, toolName)
    const permissionReq: CliPermissionRequest = {
      sessionId,
      protocol: 'acp',
      ...(typeof requestParams.toolCall?.toolCallId === 'string'
        ? { toolCallId: requestParams.toolCall.toolCallId }
        : {}),
      toolName,
      ...(typeof requestParams.toolCall?.kind === 'string'
        ? { kind: requestParams.toolCall.kind }
        : {}),
      riskHint: risk,
      summary: toolName,
      input: requestParams.toolCall?.rawInput ?? {},
      acpOptions: options,
      raw: requestParams
    }

    const requestId = randomUUID()
    if (activeRun.conversationId && options.length > 0) {
      this.updatePendingPermission(activeRun.conversationId, activeRun.runId, {
        requestId,
        ...(permissionReq.toolCallId ? { toolCallId: permissionReq.toolCallId } : {}),
        toolName,
        summary: toolName,
        risk,
        options: options.map((opt) => ({
          optionId: opt.optionId,
          name: opt.name,
          kind: opt.kind
        }))
      })
    }

    try {
      const approvalStartedAt = turnWaterfall.now()
      const decision: CliPermissionDecisionWithOption = await this.onPermissionRequest(
        permissionReq,
        {
          runId: activeRun.runId,
          kind,
          protocol: 'acp',
          payload: activeRun.payload,
          workspace: activeRun.workspace,
          signal: activeRun.controller.signal
        }
      )
      turnWaterfall.addToolApprovalWait(
        activeRun.runId,
        permissionReq.toolCallId,
        turnWaterfall.now() - approvalStartedAt
      )
      if (decision.cancelled || activeRun.controller.signal.aborted) {
        return { outcome: { outcome: 'cancelled' } } satisfies AcpPermissionRequestResult
      }
      if (
        typeof decision.selectedOptionId === 'string' &&
        options.some((opt) => opt.optionId === decision.selectedOptionId)
      ) {
        return {
          outcome: { outcome: 'selected', optionId: decision.selectedOptionId }
        } satisfies AcpPermissionRequestResult
      }
      if (!decision.approved) {
        return rejectFallback()
      }
      const preferred =
        decision.remember && risk === 'read'
          ? ['allow_always', 'allow_once']
          : ['allow_once', 'allow_always']
      const allow = pickPermissionOption(options, preferred)
      return allow
        ? ({
            outcome: { outcome: 'selected', optionId: allow.optionId }
          } satisfies AcpPermissionRequestResult)
        : rejectFallback()
    } catch {
      return activeRun.controller.signal.aborted
        ? ({ outcome: { outcome: 'cancelled' } } satisfies AcpPermissionRequestResult)
        : rejectFallback()
    } finally {
      if (activeRun.conversationId && options.length > 0) {
        this.updatePendingPermission(activeRun.conversationId, activeRun.runId, null)
      }
    }
  }

  private async handleDirectPermissionRequest(
    kind: CliRuntimeKind,
    protocol: CliRuntimeProtocol,
    req: CliPermissionRequest,
    boundRunId?: string,
    boundConversationId?: string
  ): Promise<CliPermissionDecision> {
    let resolvedRunId = req.sessionId ? this.sessionToRunId.get(req.sessionId) : undefined
    if (!resolvedRunId && boundConversationId) {
      for (const candidate of this.activeRuns.values()) {
        if (candidate.conversationId === boundConversationId && candidate.kind === kind) {
          resolvedRunId = candidate.runId
          break
        }
      }
    }
    if (!resolvedRunId) {
      resolvedRunId = boundRunId
    }
    const activeRun = resolvedRunId ? this.activeRuns.get(resolvedRunId) : undefined
    if (!activeRun || activeRun.controller.signal.aborted) {
      return { approved: false, cancelled: true, reason: 'Run is no longer active' }
    }
    if (!this.onPermissionRequest) {
      return { approved: false, cancelled: false, reason: 'Permission handler unavailable' }
    }

    const risk = resolveCliPermissionRisk(req.kind, req.riskHint, req.toolName)
    const approvalStartedAt = turnWaterfall.now()
    try {
      const decision = await this.onPermissionRequest(
        {
          ...req,
          protocol,
          riskHint: risk
        },
        {
          runId: activeRun.runId,
          kind,
          protocol,
          payload: activeRun.payload,
          workspace: activeRun.workspace,
          signal: activeRun.controller.signal
        }
      )
      turnWaterfall.addToolApprovalWait(
        activeRun.runId,
        req.toolCallId,
        turnWaterfall.now() - approvalStartedAt
      )
      if (activeRun.controller.signal.aborted) {
        return { approved: false, cancelled: true, reason: 'Run was aborted' }
      }
      return {
        ...decision,
        approved: decision.approved === true,
        remember: decision.approved === true && decision.remember === true && risk === 'read'
      }
    } catch {
      return {
        approved: false,
        cancelled: activeRun.controller.signal.aborted,
        reason: 'Permission request failed'
      }
    }
  }

  private async emitAudit(record: CliAuditRecord): Promise<void> {
    try {
      await this.onAuditRecord(record)
    } catch {
      // Non-intrusive: audit errors never break execution.
    }
  }

  async execute(
    payload: PiRuntimeStartPayload,
    workspace?: PiWorkspaceAuthority,
    runtimeOptions?: CliExecuteRuntimeOptions
  ): Promise<PiRuntimeRunResult> {
    const kind = resolveCliProfileKind(payload.profile.id)
    if (!kind) {
      throw createRunFailedError(
        `CLI_PROFILE_UNSUPPORTED: profile ${payload.profile.id} is not an external CLI scheduler`
      )
    }

    const runId = payload.run.id
    if (this.activeRuns.has(runId)) {
      throw new Error(`Run ${runId} is already active`)
    }

    const startedAt = Date.now()
    const timeoutMs = Math.max(
      1_000,
      payload.request.timeoutMs || payload.profile.timeoutMs || 10 * 60 * 1000
    )

    const runGen = this.generation
    const reattachWorktreeId =
      typeof runtimeOptions?.reattachWorktreeId === 'string'
        ? runtimeOptions.reattachWorktreeId.trim()
        : ''
    const resumedFromInterruption = runtimeOptions?.resumedFromInterruption === true
    const conversationId = workspace?.conversationId?.trim() || payload.run.sessionId?.trim() || ''

    let driver: CliDriverResolution | null = null
    let session: ExtendedCliRuntimeSession | null = null
    let runOwnedClient: CliRuntimeClient | null = null
    let retainedPersistentClient: CliRuntimeClient | null = null
    let hasOrchestrationMcp = false
    let pooledEntry: PooledCliSession | null = null
    let shouldPoolSession = false
    let keepSessionAlive = false
    let sawFatalClientError = false
    let detachClientHealthWatch: (() => void) | null = null
    const runDetachClientHealthWatch = (): void => {
      const detach = detachClientHealthWatch
      detachClientHealthWatch = null
      detach?.()
    }
    let leasedNativeSessionId: string | null = null
    let releaseNativeLease: (() => void) | null = null
    let activeRun: ActiveCliRun | null = null
    let herdrBridge: DefaultHerdrAcpCapabilityBridge | null = null
    let timeoutTimer: NodeJS.Timeout | undefined
    let worktreeLease: WorktreeLease | null = null
    let worktreeOpts: CliWorktreeRequestOptions | null = null
    let effectiveCwd = payload.run.cwd
    let preferredModel: string | undefined
    let usage: PiRuntimeUsage = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0
    }
    let runSucceeded = false
    let hasNativeSession = false
    let deltaHandoffDroppedContent = false
    let runError: unknown = null
    let auditErrorCode: string | undefined
    let warmPoolHit = false

    const releaseCurrentNativeLease = (): void => {
      releaseNativeLease?.()
      releaseNativeLease = null
      leasedNativeSessionId = null
    }

    const doneDeferred = Promise.withResolvers<void>()

    try {
      await workspace?.assertAuthority()

      driver = await this.resolveDriver(kind)
      if (this.generation !== runGen) throw createRunInterruptedError()
      this.recordRunProtocol(runId, driver.protocol)

      preferredModel = resolvePreferredCliModel(kind, payload, workspace)
      const reasoningEffort = resolveReasoningEffort(workspace)
      const mcpServers = (await this.resolveMcpServers?.(payload, workspace)) ?? []
      const requestMetadata = toRecord(payload.request.metadata)
      const hasAutomationPolicy = Boolean(requestMetadata.automationPolicy)
      worktreeOpts = parseWorktreeRequestOptions(requestMetadata.worktree)

      if (reattachWorktreeId) {
        worktreeLease = await this.worktreeManager.reattachWorktree(reattachWorktreeId, runId)
        this.runWorktrees.set(runId, worktreeLease)
        worktreeOpts = worktreeOpts ?? { enabled: true }
      } else if (worktreeOpts) {
        worktreeLease = await this.worktreeManager.acquireWorktree({
          runId,
          conversationId: workspace?.conversationId ?? payload.run.sessionId,
          repoRoot: payload.run.cwd,
          ...(worktreeOpts.baseRef ? { baseRef: worktreeOpts.baseRef } : {}),
          ...(worktreeOpts.branchPrefix ? { branchPrefix: worktreeOpts.branchPrefix } : {}),
          ...(worktreeOpts.detached !== undefined ? { detached: worktreeOpts.detached } : {})
        })
        this.runWorktrees.set(runId, worktreeLease)
      }

      if (worktreeLease) {
        await this.onWorktreeBound?.(runId, worktreeLease)
      }

      if (this.generation !== runGen) throw createRunInterruptedError()

      effectiveCwd = worktreeLease?.effectiveCwd ?? payload.run.cwd
      const canonicalProjectRoot = await realpath(effectiveCwd).catch(() =>
        path.resolve(effectiveCwd)
      )
      const providerForLease = localAiCliProviderForKind(kind)
      const acquireNativeLease = (nativeSessionId: string | undefined): void => {
        const normalizedId = nativeSessionId?.trim() || ''
        if (!normalizedId || leasedNativeSessionId === normalizedId) return
        releaseCurrentNativeLease()
        releaseNativeLease = this.leaseRegistry.acquire({
          provider: providerForLease,
          projectRoot: canonicalProjectRoot,
          nativeSessionId: normalizedId
        })
        leasedNativeSessionId = normalizedId
      }

      const attachClientHealthWatch = (client: CliRuntimeClient): void => {
        runDetachClientHealthWatch()
        if (typeof client.on !== 'function') return
        const onFatal = (): void => {
          sawFatalClientError = true
        }
        client.on('protocol_error', onFatal)
        client.on('error', onFatal)
        client.on('close', onFatal)
        detachClientHealthWatch = () => {
          const emitter = client as unknown as {
            off?: (event: string, listener: (...args: unknown[]) => void) => void
            removeListener?: (event: string, listener: (...args: unknown[]) => void) => void
          }
          if (typeof emitter.off === 'function') {
            emitter.off('protocol_error', onFatal)
            emitter.off('error', onFatal)
            emitter.off('close', onFatal)
          } else if (typeof emitter.removeListener === 'function') {
            emitter.removeListener('protocol_error', onFatal)
            emitter.removeListener('error', onFatal)
            emitter.removeListener('close', onFatal)
          }
        }
      }

      const isEphemeralWorktree = Boolean(
        worktreeLease && worktreeOpts && worktreeOpts.cleanupOnComplete !== false
      )
      shouldPoolSession = Boolean(conversationId) && !isEphemeralWorktree

      if (driver.protocol === 'acp' && this.resolveHerdrCapabilityBridge) {
        herdrBridge =
          (await this.resolveHerdrCapabilityBridge(payload, workspace, effectiveCwd)) ?? null
      }
      const clientCapabilities = herdrBridge ? HERDR_ACP_CLIENT_CAPABILITIES : undefined
      const driverArgs = driver.args ? [...driver.args] : []
      const driverKey = `${driver.protocol}:${driver.executablePath}:${JSON.stringify(driverArgs)}:${clientCapabilities ? 'herdr' : 'plain'}`
      const mcpFingerprint = computeMcpFingerprint(mcpServers, hasAutomationPolicy)
      hasOrchestrationMcp = mcpServers.some((server) => server.name === 'tuff-orchestrator')
      const resolvedClaudePermissionMode =
        driver.protocol === 'claude-stream-json'
          ? normalizeClaudePermissionMode(
              (await this.resolveClaudePermissionMode?.(payload, workspace)) ??
                requestMetadata.claudePermissionMode
            )
          : undefined
      const resolvedCodexPermissionMode: CliRuntimePermissionMode | undefined =
        driver.protocol === 'codex-app-server'
          ? (normalizeCliPermissionMode(
              (await this.resolveCodexPermissionMode?.(payload, workspace)) ??
                requestMetadata.permissionMode
            ) ?? 'review')
          : undefined
      const effectivePermissionMode =
        driver.protocol === 'claude-stream-json'
          ? resolvedClaudePermissionMode
          : resolvedCodexPermissionMode
      const poolKey = conversationId ? this.poolKey(conversationId, kind) : ''

      const controller = new AbortController()
      let activeSessionClient: CliRuntimeClient | null = null
      const freshContext =
        runtimeOptions?.freshContext === true || requestMetadata.freshContext === true
      const readDynamicSecrets = (): readonly string[] => {
        try {
          return this.collectDynamicSecrets?.() ?? []
        } catch {
          return []
        }
      }
      let syncedBaselineSeq: number | null = null
      let promotedFromDeltaOverflow = false

      // 1. Try reusing an already-live pooled session for (conversationId, kind).
      // Disposable/ephemeral worktree runs (`!shouldPoolSession`) never touch or evict the main
      // conversation's pooled session or watermark.
      const existingPooled =
        shouldPoolSession && poolKey ? this.pooledSessions.get(poolKey) : undefined
      if (existingPooled) {
        const clientClosed =
          typeof existingPooled.client.isClosed === 'function' && existingPooled.client.isClosed()
        const canReuse =
          !freshContext &&
          shouldPoolSession &&
          !existingPooled.inUse &&
          !clientClosed &&
          existingPooled.cwd === effectiveCwd &&
          existingPooled.protocol === driver.protocol &&
          existingPooled.driverKey === driverKey &&
          existingPooled.mcpFingerprint === mcpFingerprint &&
          existingPooled.permissionMode === effectivePermissionMode

        let shouldRotateForDeltaOverflow = false
        let candidateBaseline: number | null = null
        if (canReuse) {
          const pooledNativeId =
            existingPooled.nativeSessionId || getSessionNativeId(existingPooled.session)
          const inMemorySeq =
            existingPooled.syncedThroughMessageSeq ??
            this.getSyncedWatermark(conversationId, providerForLease, pooledNativeId)
          if (
            typeof inMemorySeq === 'number' &&
            Number.isInteger(inMemorySeq) &&
            inMemorySeq >= UNSYNCED_HANDOFF_WATERMARK_SEQ
          ) {
            candidateBaseline = inMemorySeq
          } else if (this.sessionStore && conversationId && pooledNativeId) {
            const storedMeta = await this.sessionStore
              .getForConversation(conversationId, providerForLease)
              .catch(() => null)
            if (this.generation !== runGen) throw createRunInterruptedError()
            if (
              storedMeta?.nativeSessionId === pooledNativeId &&
              typeof storedMeta.syncedThroughMessageSeq === 'number' &&
              Number.isInteger(storedMeta.syncedThroughMessageSeq) &&
              storedMeta.syncedThroughMessageSeq >= UNSYNCED_HANDOFF_WATERMARK_SEQ
            ) {
              candidateBaseline = storedMeta.syncedThroughMessageSeq
            }
          }
          const deltaPreCheck = resolveCliHandoffWindow({
            history: payload.history,
            hasNativeSession: true,
            targetKind: kind,
            syncedThroughMessageSeq: candidateBaseline,
            freshContext: false,
            dynamicSecrets: readDynamicSecrets()
          })
          if (deltaPreCheck.deltaExceedsBudget) {
            shouldRotateForDeltaOverflow = true
            promotedFromDeltaOverflow = true
          }
        }

        const stillPooledAndReusable =
          canReuse &&
          !shouldRotateForDeltaOverflow &&
          this.pooledSessions.get(poolKey) === existingPooled &&
          !existingPooled.inUse &&
          !(
            typeof existingPooled.client.isClosed === 'function' && existingPooled.client.isClosed()
          )

        if (stillPooledAndReusable) {
          acquireNativeLease(
            existingPooled.nativeSessionId || getSessionNativeId(existingPooled.session)
          )
          this.clearIdleTimer(existingPooled)
          existingPooled.inUse = true
          existingPooled.lastUsedAt = Date.now()
          pooledEntry = existingPooled
          warmPoolHit = true
          session = existingPooled.session
          activeSessionClient = existingPooled.client
          attachClientHealthWatch(existingPooled.client)
          hasNativeSession = true
          syncedBaselineSeq = candidateBaseline
          if (!existingPooled.ownsClient) {
            retainedPersistentClient = existingPooled.client
            this.retainClientForRun(existingPooled.client, runId)
          }

          // Best-effort sync of model / reasoning effort if the user changed controls between turns.
          if (preferredModel) {
            const currentModelOpt = findModelConfigOption(readSessionConfigOptions(session))
            if (!currentModelOpt || currentModelOpt.currentValue !== preferredModel) {
              if (typeof session.setModel === 'function') {
                await session.setModel(preferredModel).catch(() => undefined)
              } else if (typeof session.setConfigOption === 'function' && currentModelOpt) {
                await session
                  .setConfigOption(currentModelOpt.id, preferredModel)
                  .catch(() => undefined)
              }
            }
          }
          if (reasoningEffort && typeof session.setConfigOption === 'function') {
            const reasoningOpt = findReasoningConfigOption(readSessionConfigOptions(session))
            if (reasoningOpt && reasoningOpt.currentValue !== reasoningEffort) {
              await session.setConfigOption(reasoningOpt.id, reasoningEffort).catch(() => undefined)
            }
          }
        } else {
          // Stale, mismatched, fresh-context, or delta-overflow pooled session: evict cleanly if still pooled.
          await this.evictPooledEntry(
            existingPooled,
            freshContext
              ? 'fresh_context'
              : shouldRotateForDeltaOverflow
                ? 'delta_overflow_promote'
                : 'stale_or_changed'
          )
          if (freshContext) {
            this.clearSyncedWatermark(conversationId, providerForLease)
          }
        }
      } else if (shouldPoolSession && freshContext && conversationId) {
        this.clearSyncedWatermark(conversationId, providerForLease)
      }

      // 2. No live pooled session -> check persisted native session store for resume, else create fresh.
      if (!session) {
        let sessionClient: CliRuntimeClient
        let persistedNativeId: string | undefined
        let persistedWatermark: number | null = null
        if (
          shouldPoolSession &&
          !reattachWorktreeId &&
          !freshContext &&
          !promotedFromDeltaOverflow &&
          this.sessionStore &&
          conversationId
        ) {
          const stored = await this.sessionStore.getForConversation(
            conversationId,
            providerForLease
          )
          if (
            stored?.nativeSessionId &&
            (await pathsEquivalent(stored.projectRoot, effectiveCwd))
          ) {
            const memWatermark = this.getSyncedWatermark(
              conversationId,
              providerForLease,
              stored.nativeSessionId
            )
            const dbWatermark =
              typeof stored.syncedThroughMessageSeq === 'number' &&
              Number.isInteger(stored.syncedThroughMessageSeq) &&
              stored.syncedThroughMessageSeq >= UNSYNCED_HANDOFF_WATERMARK_SEQ
                ? stored.syncedThroughMessageSeq
                : null
            if (
              memWatermark === UNSYNCED_HANDOFF_WATERMARK_SEQ ||
              dbWatermark === UNSYNCED_HANDOFF_WATERMARK_SEQ
            ) {
              persistedWatermark = UNSYNCED_HANDOFF_WATERMARK_SEQ
            } else if (memWatermark !== undefined && dbWatermark !== null) {
              persistedWatermark = Math.max(memWatermark, dbWatermark)
            } else if (memWatermark !== undefined) {
              persistedWatermark = memWatermark
            } else {
              persistedWatermark = dbWatermark
            }

            const deltaPreCheck = resolveCliHandoffWindow({
              history: payload.history,
              hasNativeSession: true,
              targetKind: kind,
              syncedThroughMessageSeq: persistedWatermark,
              freshContext: false,
              dynamicSecrets: readDynamicSecrets()
            })
            if (deltaPreCheck.deltaExceedsBudget) {
              promotedFromDeltaOverflow = true
            } else {
              persistedNativeId = stored.nativeSessionId
            }
          }
        }

        if (driver.protocol === 'claude-stream-json') {
          const claudePermissionMode = resolvedClaudePermissionMode
          const spawnClaude = async (
            resumeId?: string
          ): Promise<{ client: ClaudeStreamClient; session: ExtendedCliRuntimeSession }> => {
            const spawnedClaude = await ClaudeStreamClient.spawn({
              executablePath: driver!.executablePath,
              cwd: effectiveCwd,
              env: withExecutableDirOnPath(process.env, driver!.executablePath),
              ...(preferredModel ? { model: preferredModel } : {}),
              ...(reasoningEffort ? { reasoningEffort } : {}),
              ...(mcpServers.length > 0 ? { mcpServers } : {}),
              ...(hasAutomationPolicy ? { strictMcpConfig: true } : {}),
              ...(claudePermissionMode
                ? { permissionMode: claudePermissionMode as ClaudePermissionMode }
                : {}),
              ...(resumeId ? { resumeSessionId: resumeId } : {}),
              onPermission: (req) =>
                this.handleDirectPermissionRequest(
                  'claude',
                  'claude-stream-json',
                  req,
                  runId,
                  conversationId || undefined
                )
            })
            if (this.generation !== runGen) {
              await spawnedClaude.close().catch(() => undefined)
              throw createRunInterruptedError()
            }
            const created = (await spawnedClaude.createSession({
              cwd: effectiveCwd,
              ...(preferredModel ? { model: preferredModel } : {}),
              ...(reasoningEffort ? { reasoningEffort } : {}),
              ...(mcpServers.length > 0 ? { mcpServers } : {}),
              ...(resumeId ? { resumeSessionId: resumeId } : {})
            })) as ExtendedCliRuntimeSession
            return { client: spawnedClaude, session: created }
          }

          let claudeResult: { client: ClaudeStreamClient; session: ExtendedCliRuntimeSession }
          if (persistedNativeId) {
            acquireNativeLease(persistedNativeId)
            try {
              claudeResult = await spawnClaude(persistedNativeId)
              hasNativeSession = true
              syncedBaselineSeq = persistedWatermark
            } catch (resumeError) {
              releaseCurrentNativeLease()
              if (this.generation !== runGen) throw resumeError
              cliHostLog.warn('Claude native session resume failed; starting fresh session', {
                meta: { conversationId, reason: projectRunFailureDetail(resumeError) }
              })
              syncedBaselineSeq = null
              claudeResult = await spawnClaude(undefined)
            }
          } else {
            claudeResult = await spawnClaude(undefined)
          }

          runOwnedClient = claudeResult.client
          sessionClient = claudeResult.client
          activeSessionClient = claudeResult.client
          attachClientHealthWatch(sessionClient)
          this.ephemeralClients.add(claudeResult.client)
          if (typeof claudeResult.client.on === 'function') {
            claudeResult.client.on('close', () => {
              this.ephemeralClients.delete(claudeResult.client)
              this.purgePooledSessionsForClient(claudeResult.client)
            })
          }
          session = claudeResult.session
        } else {
          const liveClientsBefore = new Set(
            Array.from(this.persistentClients.values(), (live) => live.client)
          )
          const entry = await this.ensurePersistentClient(driver, {
            mcpServers,
            strictMcpServers: hasAutomationPolicy,
            ...(clientCapabilities ? { clientCapabilities } : {})
          })
          if (this.generation !== runGen) throw createRunInterruptedError()
          warmPoolHit = liveClientsBefore.has(entry.client)
          retainedPersistentClient = entry.client
          sessionClient = entry.client
          activeSessionClient = entry.client
          attachClientHealthWatch(sessionClient)
          this.retainClientForRun(entry.client, runId)

          const createProtocolSession = async (
            resumeId?: string
          ): Promise<ExtendedCliRuntimeSession> => {
            if (driver!.protocol === 'acp') {
              return (await entry.client.createSession({
                cwd: effectiveCwd,
                ...(resumeId ? { resumeSessionId: resumeId } : {}),
                ...(preferredModel ? { model: preferredModel } : {}),
                ...(reasoningEffort ? { reasoningEffort } : {}),
                ...(mcpServers.length > 0 ? { mcpServers } : {})
              })) as ExtendedCliRuntimeSession
            }
            return (await entry.client.createSession({
              cwd: effectiveCwd,
              ...(resumeId ? { resumeSessionId: resumeId } : {}),
              ...(preferredModel ? { model: preferredModel } : {}),
              ...(reasoningEffort ? { reasoningEffort } : {}),
              permissionMode: resolvedCodexPermissionMode ?? 'review'
            })) as ExtendedCliRuntimeSession
          }

          if (persistedNativeId) {
            acquireNativeLease(persistedNativeId)
            try {
              session = await createProtocolSession(persistedNativeId)
              hasNativeSession = true
              syncedBaselineSeq = persistedWatermark
            } catch (resumeError) {
              releaseCurrentNativeLease()
              if (this.generation !== runGen) throw resumeError
              cliHostLog.warn(`${kind} native session resume failed; starting fresh session`, {
                meta: { conversationId, reason: projectRunFailureDetail(resumeError) }
              })
              syncedBaselineSeq = null
              session = await createProtocolSession(undefined)
            }
          } else {
            session = await createProtocolSession(undefined)
          }
        }

        if (shouldPoolSession && poolKey) {
          pooledEntry = {
            key: poolKey,
            conversationId,
            kind,
            protocol: driver.protocol,
            cwd: effectiveCwd,
            driverKey,
            mcpFingerprint,
            ...(effectivePermissionMode ? { permissionMode: effectivePermissionMode } : {}),
            client: sessionClient,
            ownsClient: Boolean(runOwnedClient),
            session,
            nativeSessionId: getSessionNativeId(session),
            ...(hasNativeSession && syncedBaselineSeq !== null
              ? { syncedThroughMessageSeq: syncedBaselineSeq }
              : {}),
            inUse: true,
            lastUsedAt: Date.now(),
            configOptions: readSessionConfigOptions(session),
            modes: readSessionModes(session),
            availableCommands: readSessionAvailableCommands(session),
            supportsSteering: Boolean(session.supportsSteering)
          }
          this.pooledSessions.set(poolKey, pooledEntry)
        }
      }

      if (this.generation !== runGen) {
        throw createRunInterruptedError()
      }

      const initialNativeId = getSessionNativeId(session)
      acquireNativeLease(initialNativeId)
      if (conversationId) {
        this.lastConversationMeta.set(conversationId, {
          kind,
          protocol: driver.protocol,
          cwd: effectiveCwd,
          ...(initialNativeId ? { nativeSessionId: initialNativeId } : {})
        })
      }

      activeRun = {
        runId,
        conversationId,
        kind,
        protocol: driver.protocol,
        client: activeSessionClient!,
        sessionId: session.sessionId,
        session,
        controller,
        payload,
        workspace,
        herdrBridge,
        cancelled: false,
        interrupted: false,
        timedOut: false,
        timeoutMs,
        donePromise: doneDeferred.promise,
        resolveDone: doneDeferred.resolve,
        pendingSteers: [],
        appendedSteerIds: new Set(),
        steerAttachments: new Map(),
        dispatchedSteerIds: new Set(),
        steerDrainInFlight: false
      }
      this.activeRuns.set(runId, activeRun)
      if (session.sessionId) {
        this.sessionToRunId.set(session.sessionId, runId)
      }
      if (workspace?.turnId) {
        turnWaterfall.bindRun(workspace.turnId, runId)
        turnWaterfall.markRuntimeReady(runId, {
          runtimeReadyMs: turnWaterfall.now() - startedAt,
          warmPoolHit
        })
      }

      let currentConfigOptions = readSessionConfigOptions(session)
      let currentModes = readSessionModes(session)
      let currentAvailableCommands = readSessionAvailableCommands(session)
      let currentPlan: WorkspaceExternalCliPlanEntry[] | undefined = pooledEntry?.plan
      let currentNativeSessionId = initialNativeId
      let sawConfigUpdate = false
      let sawModeUpdate = false
      let sawCommandsUpdate = false

      const publishState = (emitRunEvent: boolean): void => {
        if (!conversationId) return
        const currentSupportsSteering = Boolean(session!.supportsSteering)
        const state: WorkspaceExternalCliState = {
          kind,
          protocol: driver!.protocol,
          hasAcpAdapter: driver!.protocol === 'acp',
          supportsSteering: currentSupportsSteering,
          sessionActive: true,
          ...(currentNativeSessionId ? { nativeSessionId: currentNativeSessionId } : {}),
          configOptions: currentConfigOptions,
          ...(currentModes ? { modes: currentModes } : {}),
          availableCommands: currentAvailableCommands,
          ...(currentPlan ? { plan: currentPlan } : {}),
          pendingPermission: this.conversationStates.get(conversationId)?.pendingPermission ?? null,
          updatedAt: Date.now()
        }
        if (pooledEntry) {
          pooledEntry.configOptions = currentConfigOptions
          pooledEntry.modes = currentModes
          pooledEntry.availableCommands = currentAvailableCommands
          pooledEntry.plan = currentPlan
          pooledEntry.nativeSessionId = currentNativeSessionId
          pooledEntry.supportsSteering = currentSupportsSteering
        }
        this.recordConversationState(conversationId, state, emitRunEvent ? runId : undefined)
      }

      // Publish initial channel & ACP state right after session creation/reuse.
      if (conversationId) {
        publishState(false)
      }

      timeoutTimer = setTimeout(() => {
        if (!activeRun || !this.activeRuns.has(runId)) return
        activeRun.timedOut = true
        activeRun.controller.abort()
        void activeRun.session.cancel().catch(() => undefined)
      }, timeoutMs)

      const providerId = cliProviderIdForKind(kind)
      const defaultModel = cliDefaultModelLabel(kind, driver.protocol)

      if (workspace) {
        await this.onEvent?.({
          runId,
          type: 'provider_response',
          payload: {
            provider: providerId,
            model: preferredModel ?? defaultModel,
            usageReported: false
          }
        })
      }

      let output = ''
      let hadToolActivitySinceText = false
      let toolCallCount = 0
      const startedToolCalls = new Map<string, string>()
      const endedToolCalls = new Set<string>()

      const dynamicSecrets = readDynamicSecrets()
      const handoffWindow = resolveCliHandoffWindow({
        history: payload.history,
        hasNativeSession,
        targetKind: kind,
        syncedThroughMessageSeq: syncedBaselineSeq,
        freshContext,
        dynamicSecrets
      })
      let handoffBlock = ''
      if (handoffWindow.mode !== 'none') {
        const gitStateDigest = await this.collectGitStateDigest(effectiveCwd).catch(() => null)
        const targetLabel = formatExecutorDisplayLabel({ kind })
        const previousLabel = findPreviousExecutorLabel(
          handoffWindow.entries.length > 0 ? handoffWindow.entries : payload.history,
          workspace?.previousTurnMeta
        )
        const prevProfileId = workspace?.previousTurnMeta?.profileId
        const prevKind = resolveCliProfileKind(prevProfileId)
        const isSameRuntimeRecovery =
          handoffWindow.mode === 'portable' &&
          (prevKind === kind ||
            (Boolean(prevProfileId) && prevProfileId === payload.profile.id) ||
            (!prevProfileId &&
              !workspace?.previousTurnMeta?.provider &&
              previousLabel === targetLabel))
        const handoff = buildCliHandoffPrompt({
          mode: handoffWindow.mode,
          allHistory: payload.history,
          entries: handoffWindow.entries,
          targetKind: kind,
          targetLabel,
          previousLabel,
          isSameRuntimeRecovery,
          gitStateDigest,
          dynamicSecrets
        })
        handoffBlock = handoff.text
        if (handoffWindow.mode === 'delta' && handoff.contentTruncated) {
          deltaHandoffDroppedContent = true
        }
        await this.onEvent?.({
          runId,
          type: 'provider_handoff',
          level: 'info',
          payload: {
            mode: handoffWindow.mode,
            fromLabel: previousLabel,
            toLabel: targetLabel,
            ...(prevProfileId ? { fromProfileId: prevProfileId } : {}),
            toProfileId: payload.profile.id,
            ...(workspace?.previousTurnMeta?.provider
              ? { fromProvider: workspace.previousTurnMeta.provider }
              : {}),
            toProvider: providerId,
            ...(workspace?.previousTurnMeta?.model
              ? { fromModel: workspace.previousTurnMeta.model }
              : {}),
            ...(preferredModel ? { toModel: preferredModel } : {}),
            toKind: kind,
            isSameRuntimeRecovery,
            ...(handoffWindow.baselineSeq !== null
              ? { syncedFromSeq: handoffWindow.baselineSeq }
              : {}),
            ...(handoffWindow.latestHistorySeq !== null && !deltaHandoffDroppedContent
              ? { syncedThroughSeq: handoffWindow.latestHistorySeq }
              : {}),
            unsyncedCount: handoffWindow.unsyncedCount,
            promotedFromDeltaOverflow,
            redacted: handoff.redacted,
            truncated: handoff.truncated,
            at: Date.now()
          }
        })
      }

      const promptContent = buildCliPromptContent(payload, workspace, {
        handoffBlock,
        resumedFromInterruption
      })

      if (workspace?.onRunActive) {
        void Promise.resolve()
          .then(() => {
            if (this.activeRuns.has(runId) && !controller.signal.aborted) {
              return workspace.onRunActive?.(runId)
            }
            return undefined
          })
          .catch(() => undefined)
      }

      turnWaterfall.beginStep(runId, 1)
      for await (const rawEvent of session.promptStream(promptContent, {
        signal: controller.signal
      })) {
        if (controller.signal.aborted) break
        const event = rawEvent as ExtendedCliRuntimeStreamEvent
        if (event.type === 'thinking' || event.type === 'delta' || event.type === 'tool_call') {
          turnWaterfall.markStepFirstToken(runId)
        }

        const observedNativeId = getSessionNativeId(session)
        if (observedNativeId && observedNativeId !== currentNativeSessionId) {
          acquireNativeLease(observedNativeId)
          currentNativeSessionId = observedNativeId
          if (conversationId) {
            this.lastConversationMeta.set(conversationId, {
              kind,
              protocol: driver.protocol,
              cwd: effectiveCwd,
              nativeSessionId: currentNativeSessionId
            })
            publishState(true)
          }
        }

        if (event.type === 'thinking' && event.text) {
          await this.onEvent?.({
            runId,
            type: 'reasoning',
            level: 'info',
            payload: { delta: event.text }
          })
        } else if (event.type === 'delta' && event.text) {
          let textChunk = event.text
          if (hadToolActivitySinceText) {
            hadToolActivitySinceText = false
            if (output.length > 0 && !/\n\n$/.test(output) && !/^\n\n/.test(textChunk)) {
              const sep = /\n$/.test(output) || /^\n/.test(textChunk) ? '\n' : '\n\n'
              textChunk = sep + textChunk
            }
          }
          output += textChunk
          await this.onEvent?.({
            runId,
            type: 'text',
            level: 'info',
            payload: { delta: textChunk }
          })
        } else if (event.type === 'tool_call' && event.toolCall) {
          if (output.length > 0) {
            hadToolActivitySinceText = true
          }
          const { toolCallId, toolName, args } = event.toolCall
          if (!startedToolCalls.has(toolCallId)) {
            startedToolCalls.set(toolCallId, toolName)
            toolCallCount += 1
            turnWaterfall.beginTool(runId, toolCallId, toolName)
            await this.onEvent?.({
              runId,
              type: 'tool_execution_start',
              level: 'info',
              payload: {
                toolCallId,
                toolName,
                args: this.sanitizeToolOutput(args ?? {})
              }
            })
          }
        } else if (event.type === 'tool_result' && event.toolCall) {
          if (output.length > 0) {
            hadToolActivitySinceText = true
          }
          const { toolCallId, isError, result } = event.toolCall
          const toolName = startedToolCalls.get(toolCallId) ?? event.toolCall.toolName
          if (!endedToolCalls.has(toolCallId)) {
            endedToolCalls.add(toolCallId)
            const normalizedResult = normalizeToolResultPayload(result, this.sanitizeToolOutput)
            if (turnWaterfall.isRunTraced(runId)) {
              turnWaterfall.endTool(runId, toolCallId, {
                isError: isError === true,
                ...measureToolOutput(normalizedResult)
              })
            }
            await this.onEvent?.({
              runId,
              type: 'tool_execution_end',
              level: isError ? 'warn' : 'info',
              payload: {
                toolCallId,
                toolName,
                result: normalizedResult,
                isError: isError === true
              }
            })
          }
        } else if (event.type === 'usage' && event.usage) {
          usage = {
            promptTokens: event.usage.inputTokens ?? usage.promptTokens,
            completionTokens: event.usage.outputTokens ?? usage.completionTokens,
            totalTokens: event.usage.totalTokens ?? usage.totalTokens,
            cacheReadTokens: event.usage.cacheReadTokens ?? usage.cacheReadTokens,
            cost: event.usage.cost?.total ?? usage.cost
          }
        } else if (event.type === 'config_option_update' && Array.isArray(event.configOptions)) {
          sawConfigUpdate = true
          currentConfigOptions = [...event.configOptions]
          publishState(true)
        } else if (event.type === 'current_mode_update') {
          sawModeUpdate = true
          currentModes = event.modes
            ? {
                availableModes: [...event.modes.availableModes],
                currentModeId: event.modes.currentModeId ?? event.currentModeId
              }
            : {
                availableModes: currentModes?.availableModes ?? [],
                currentModeId: event.currentModeId
              }
          publishState(true)
        } else if (
          event.type === 'available_commands_update' &&
          Array.isArray(event.availableCommands)
        ) {
          sawCommandsUpdate = true
          currentAvailableCommands = normalizeAvailableCommands(event.availableCommands)
          publishState(true)
        } else if (event.type === 'plan' && Array.isArray(event.entries)) {
          currentPlan = normalizePlanEntries(event.entries)
          publishState(true)
        }
      }

      // Capture final native session id (some CLIs emit it only on completion/init).
      turnWaterfall.endStepLlm(runId, usage)
      const finalNativeId = getSessionNativeId(session)
      if (finalNativeId) {
        currentNativeSessionId = finalNativeId
      }

      if (activeRun.interrupted) {
        auditErrorCode = 'INTELLIGENCE_INTERRUPTED'
        throw createRunInterruptedError()
      }
      if (activeRun.timedOut) {
        auditErrorCode = 'PROVIDER_TIMEOUT'
        throw createRunFailedError(`${kind.toUpperCase()} runtime timed out after ${timeoutMs}ms`)
      }
      if (activeRun.cancelled || controller.signal.aborted) {
        auditErrorCode = 'INTELLIGENCE_CANCELLED'
        throw createRunCancelledError()
      }

      // Refresh cached state from session getters when no streamed update arrived during the turn.
      if (!sawConfigUpdate) {
        const finalConfigOptions = readSessionConfigOptions(session)
        if (finalConfigOptions.length > 0) currentConfigOptions = finalConfigOptions
      }
      if (!sawModeUpdate) {
        const finalModes = readSessionModes(session)
        if (finalModes) currentModes = finalModes
      }
      if (!sawCommandsUpdate) {
        const finalCommands = readSessionAvailableCommands(session)
        if (finalCommands.length > 0) currentAvailableCommands = finalCommands
      }
      if (conversationId) {
        if (currentNativeSessionId) {
          this.lastConversationMeta.set(conversationId, {
            kind,
            protocol: driver.protocol,
            cwd: effectiveCwd,
            nativeSessionId: currentNativeSessionId
          })
        }
        publishState(false)
      }

      if (workspace) {
        await this.onEvent?.({
          runId,
          type: 'message_end',
          payload: {
            message: {
              role: 'assistant',
              stopReason: 'stop',
              content: [{ type: 'text', text: output }]
            }
          }
        })
        if (usage.totalTokens > 0) {
          await this.onEvent?.({
            runId,
            type: 'provider_response',
            payload: {
              provider: providerId,
              model: preferredModel ?? defaultModel,
              usageReported: true,
              usage
            }
          })
        }
      }

      await this.onRecord?.(runId, {
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: output }],
          stopReason: 'stop'
        },
        modelSteps: 1,
        toolCalls: toolCallCount,
        usage,
        costKnown: typeof usage.cost === 'number'
      })

      runSucceeded = true

      return {
        runId,
        output,
        usage
      }
    } catch (error) {
      runError = error
      if (activeRun?.interrupted) {
        auditErrorCode = auditErrorCode ?? 'INTELLIGENCE_INTERRUPTED'
        throw createRunInterruptedError()
      }
      if (activeRun?.timedOut) {
        auditErrorCode = auditErrorCode ?? 'PROVIDER_TIMEOUT'
        throw createRunFailedError(`${kind.toUpperCase()} runtime timed out after ${timeoutMs}ms`)
      }
      if (activeRun?.cancelled) {
        auditErrorCode = auditErrorCode ?? 'INTELLIGENCE_CANCELLED'
        throw createRunCancelledError()
      }
      auditErrorCode = auditErrorCode ?? 'INTELLIGENCE_INVOCATION_FAILED'
      if (isPiRuntimeControlError(error)) throw error
      throw createRunFailedError(
        projectRunFailureDetail(error) || `${kind.toUpperCase()} runtime execution failed`
      )
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer)
      turnWaterfall.endStepLlm(runId)
      runDetachClientHealthWatch()
      herdrBridge?.dispose()
      this.activeRuns.delete(runId)
      if (session?.sessionId && this.sessionToRunId.get(session.sessionId) === runId) {
        this.sessionToRunId.delete(session.sessionId)
      }

      // Advance per-(conversationId, provider, nativeSessionId) sync watermark ONLY for poolable
      // sessions on clean run completion (and never when a rolling un-sequenced history lacks
      // genuine monotonic `seq` IDs or when a bounded delta dropped unsynced content). Disposable
      // ephemeral worktree runs (`!shouldPoolSession`) never alter another native session's
      // watermark. If a brand-new/rotated poolable session (`!hasNativeSession`) fails/cancels
      // before completing its first turn, persist explicit `-1` ("0 synced", distinct from legacy
      // NULL) so retries deliver a full Portable Handoff instead of triggering legacy NULL inference.
      const providerForStore = localAiCliProviderForKind(kind)
      const persistNativeId = getSessionNativeId(session)
      let completedWatermarkSeq: number | undefined
      if (shouldPoolSession && persistNativeId) {
        if (runSucceeded && !deltaHandoffDroppedContent) {
          if (
            typeof workspace?.turnAssistantSeq === 'number' &&
            Number.isInteger(workspace.turnAssistantSeq) &&
            workspace.turnAssistantSeq >= 0
          ) {
            completedWatermarkSeq = workspace.turnAssistantSeq
          } else if (
            typeof workspace?.turnUserSeq === 'number' &&
            Number.isInteger(workspace.turnUserSeq) &&
            workspace.turnUserSeq >= 0
          ) {
            completedWatermarkSeq = workspace.turnUserSeq + 1
          } else {
            const latestHistory = getLatestHistorySeq(payload.history)
            if (latestHistory !== null) {
              completedWatermarkSeq = latestHistory + 2
            }
          }
          if (conversationId && completedWatermarkSeq !== undefined) {
            this.recordSyncedWatermark(
              conversationId,
              providerForStore,
              persistNativeId,
              completedWatermarkSeq
            )
            if (pooledEntry) {
              pooledEntry.syncedThroughMessageSeq =
                pooledEntry.syncedThroughMessageSeq !== undefined &&
                pooledEntry.nativeSessionId === persistNativeId
                  ? Math.max(pooledEntry.syncedThroughMessageSeq, completedWatermarkSeq)
                  : completedWatermarkSeq
            }
          }
        } else if (!runSucceeded && !hasNativeSession && session) {
          completedWatermarkSeq = UNSYNCED_HANDOFF_WATERMARK_SEQ
          if (conversationId) {
            this.setSyncedWatermarkExact(
              conversationId,
              providerForStore,
              persistNativeId,
              UNSYNCED_HANDOFF_WATERMARK_SEQ
            )
          }
          if (pooledEntry) {
            pooledEntry.syncedThroughMessageSeq = UNSYNCED_HANDOFF_WATERMARK_SEQ
          }
        }
      }

      // Persist native session ID whenever known (even on cancel/error, so resume/handoff works).
      if (
        shouldPoolSession &&
        conversationId &&
        persistNativeId &&
        this.sessionStore &&
        this.generation === runGen
      ) {
        await this.sessionStore
          .upsertForConversation({
            conversationId,
            projectId: workspace?.projectId ?? null,
            provider: providerForStore,
            projectRoot: effectiveCwd,
            nativeSessionId: persistNativeId,
            prompt: payload.run.objective || payload.request.objective || '',
            ...(completedWatermarkSeq !== undefined
              ? { syncedThroughMessageSeq: completedWatermarkSeq }
              : {})
          })
          .catch(() => undefined)
      }

      const clientClosed =
        Boolean(pooledEntry) &&
        typeof pooledEntry!.client.isClosed === 'function' &&
        pooledEntry!.client.isClosed()
      const canPreserveAfterOutcome =
        runSucceeded ||
        activeRun?.cancelled === true ||
        (runError !== null && !isFatalCliSessionError(runError))
      keepSessionAlive =
        shouldPoolSession &&
        Boolean(pooledEntry) &&
        this.generation === runGen &&
        !clientClosed &&
        !sawFatalClientError &&
        activeRun?.interrupted !== true &&
        activeRun?.timedOut !== true &&
        canPreserveAfterOutcome

      let removedPooledEntry = false
      if (keepSessionAlive && pooledEntry && this.generation === runGen) {
        pooledEntry.inUse = false
        pooledEntry.lastUsedAt = Date.now()
        if (persistNativeId) pooledEntry.nativeSessionId = persistNativeId
        this.armIdleTimer(pooledEntry)
        if (conversationId) {
          const state = this.conversationStates.get(conversationId)
          if (state && state.kind === kind && state.pendingPermission !== null) {
            this.recordConversationState(conversationId, {
              ...state,
              sessionActive: true,
              pendingPermission: null,
              updatedAt: Date.now()
            })
          }
        }
      } else {
        if (pooledEntry && this.pooledSessions.get(pooledEntry.key) === pooledEntry) {
          this.clearIdleTimer(pooledEntry)
          this.pooledSessions.delete(pooledEntry.key)
          removedPooledEntry = true
        }
        if (session) {
          await session.close().catch(() => undefined)
        }
        const ownedClientToClose =
          runOwnedClient ?? (pooledEntry?.ownsClient ? pooledEntry.client : null)
        if (ownedClientToClose) {
          this.ephemeralClients.delete(ownedClientToClose)
          await ownedClientToClose.close().catch(() => undefined)
        }
        if (conversationId) {
          const state = this.conversationStates.get(conversationId)
          if (state && state.kind === kind) {
            this.recordConversationState(conversationId, {
              ...state,
              sessionActive: false,
              pendingPermission: null,
              updatedAt: Date.now()
            })
          }
        }
        if (removedPooledEntry && pooledEntry) {
          this.notifySessionEvicted(
            pooledEntry.conversationId,
            pooledEntry.kind,
            'run_not_preserved',
            { mcpFingerprint: pooledEntry.mcpFingerprint }
          )
        }
      }

      releaseCurrentNativeLease()

      if (retainedPersistentClient) {
        await this.releaseClientForRun(retainedPersistentClient, runId)
        if (
          driver?.protocol === 'codex-app-server' &&
          (removedPooledEntry || !session || Boolean(worktreeLease) || hasOrchestrationMcp)
        ) {
          this.pruneIdleCodexClients(undefined, { onlyScoped: true })
        }
      }

      const interruptedByShutdown = activeRun?.interrupted === true || this.generation !== runGen
      if (
        !interruptedByShutdown &&
        worktreeLease &&
        worktreeOpts &&
        (!activeRun || worktreeOpts.cleanupOnComplete !== false)
      ) {
        try {
          const released = await this.worktreeManager.releaseWorktree(worktreeLease.worktreeId, {
            force: worktreeOpts.forceCleanup === true
          })
          if (released.removed) {
            this.runWorktrees.delete(runId)
          }
        } catch (releaseError) {
          const code = isGitWorktreeError(releaseError) ? releaseError.code : 'UNKNOWN'
          cliHostLog.warn('Preserving run worktree after completion', {
            meta: { runId, worktreeId: worktreeLease.worktreeId, reason: code }
          })
        }
      }

      if (driver) {
        void this.emitAudit({
          runId,
          kind,
          protocol: driver.protocol,
          provider: cliProviderIdForKind(kind),
          model: preferredModel ?? cliDefaultModelLabel(kind, driver.protocol),
          caller: workspace ? 'home-workspace' : 'orchestrator',
          usage,
          latencyMs: Math.max(0, Date.now() - startedAt),
          success: runSucceeded,
          ...(auditErrorCode ? { errorCode: auditErrorCode } : {})
        })
      }

      doneDeferred.resolve()
    }
  }

  syncSteers(
    runId: string,
    items: PiRuntimeSteerItem[],
    attachmentsById?: ReadonlyMap<string, IntelligenceMessageAttachment[]>
  ): boolean {
    const run = this.activeRuns.get(runId)
    if (!run || run.controller.signal.aborted || run.cancelled || run.interrupted || run.timedOut) {
      return false
    }
    if (!run.session.supportsSteering || typeof run.session.steer !== 'function') {
      return false
    }
    const syncedIds = new Set(items.map((item) => item.id))
    const preservedAppended = run.pendingSteers.filter(
      (existing) =>
        run.appendedSteerIds.has(existing.id) &&
        !syncedIds.has(existing.id) &&
        !run.dispatchedSteerIds.has(existing.id)
    )
    const syncedPending = items.filter((item) => !run.dispatchedSteerIds.has(item.id))
    run.pendingSteers = [...syncedPending, ...preservedAppended]
    if (attachmentsById) {
      for (const [steerId, attachments] of attachmentsById) {
        if (attachments.length > 0) {
          run.steerAttachments.set(steerId, attachments)
        } else {
          run.steerAttachments.delete(steerId)
        }
      }
    }
    if (run.pendingSteers.length > 0) {
      this.drainRunSteers(run)
    }
    return true
  }

  /**
   * Append a single mid-turn steer item to an active CLI run without wiping
   * previously queued unconsumed steers.
   */
  appendSteer(
    runId: string,
    item: PiRuntimeSteerItem,
    attachments?: IntelligenceMessageAttachment[]
  ): boolean {
    const run = this.activeRuns.get(runId)
    if (!run || run.controller.signal.aborted || run.cancelled || run.interrupted || run.timedOut) {
      return false
    }
    if (!run.session.supportsSteering || typeof run.session.steer !== 'function') {
      return false
    }
    if (run.dispatchedSteerIds.has(item.id)) {
      return true
    }
    run.appendedSteerIds.add(item.id)
    const existingIndex = run.pendingSteers.findIndex((existing) => existing.id === item.id)
    if (existingIndex >= 0) {
      run.pendingSteers[existingIndex] = item
    } else {
      run.pendingSteers.push(item)
    }
    if (attachments && attachments.length > 0) {
      run.steerAttachments.set(item.id, attachments)
    } else if (attachments) {
      run.steerAttachments.delete(item.id)
    }
    this.drainRunSteers(run)
    return true
  }

  private drainRunSteers(run: ActiveCliRun): void {
    if (run.steerDrainInFlight) return
    run.steerDrainInFlight = true
    void (async () => {
      try {
        while (run.pendingSteers.length > 0) {
          if (
            !this.activeRuns.has(run.runId) ||
            run.controller.signal.aborted ||
            run.cancelled ||
            run.interrupted ||
            run.timedOut
          ) {
            break
          }
          if (!run.session.supportsSteering || typeof run.session.steer !== 'function') {
            break
          }
          const next = run.pendingSteers.shift()!
          if (run.dispatchedSteerIds.has(next.id)) continue
          const content = buildSteerPromptContent(next.text, run.steerAttachments.get(next.id))
          run.dispatchedSteerIds.add(next.id)
          try {
            await run.session.steer(content, { signal: run.controller.signal })
            if (run.controller.signal.aborted || !this.activeRuns.has(run.runId)) {
              break
            }
            run.steerAttachments.delete(next.id)
            run.appendedSteerIds.delete(next.id)
            await this.onEvent?.({
              runId: run.runId,
              type: 'steer_consumed',
              level: 'info',
              payload: {
                steerId: next.id,
                text: next.text,
                createdAt: next.createdAt
              }
            })
          } catch (error) {
            run.dispatchedSteerIds.delete(next.id)
            cliHostLog.warn('Failed to deliver mid-turn steer to external CLI', {
              meta: {
                runId: run.runId,
                kind: run.kind,
                protocol: run.protocol,
                steerId: next.id,
                reason: projectRunFailureDetail(error)
              }
            })
            if (!run.session.supportsSteering && run.conversationId) {
              const currentState = this.conversationStates.get(run.conversationId)
              if (currentState && currentState.kind === run.kind && currentState.supportsSteering) {
                const pooled = this.pooledSessions.get(this.poolKey(run.conversationId, run.kind))
                if (pooled) pooled.supportsSteering = false
                this.recordConversationState(
                  run.conversationId,
                  {
                    ...currentState,
                    supportsSteering: false,
                    updatedAt: Date.now()
                  },
                  run.runId
                )
              }
              break
            }
          }
        }
      } finally {
        run.steerDrainInFlight = false
        if (
          run.pendingSteers.length > 0 &&
          this.activeRuns.has(run.runId) &&
          !run.controller.signal.aborted &&
          !run.cancelled &&
          !run.interrupted &&
          !run.timedOut &&
          run.session.supportsSteering &&
          typeof run.session.steer === 'function'
        ) {
          this.drainRunSteers(run)
        }
      }
    })()
  }

  cancel(runId: string): boolean {
    const run = this.activeRuns.get(runId)
    if (!run) return false
    run.cancelled = true
    run.controller.abort()
    void run.session.cancel().catch(() => undefined)
    return true
  }

  /**
   * L012: Applies `interactionMode` (`default` | `plan`) and validated `providerOptions`
   * onto any live pooled ACP / external CLI session for `conversationId`, without ever
   * breaching `permissionCeiling`.
   */
  async applySessionConfiguration(params: {
    conversationId: string
    interactionMode?: 'default' | 'plan'
    providerOptions?: Record<string, unknown>
    permissionCeiling: CliRuntimePermissionMode
  }): Promise<{ appliedMode: boolean; appliedOptionKeys: string[] }> {
    let appliedMode = false
    const appliedOptionKeys: string[] = []
    for (const pooled of this.pooledSessions.values()) {
      if (pooled.conversationId !== params.conversationId) continue
      if (params.interactionMode && typeof pooled.session.setMode === 'function') {
        await pooled.session.setMode(params.interactionMode)
        appliedMode = true
      }
      if (params.providerOptions && typeof pooled.session.setConfigOption === 'function') {
        for (const [key, value] of Object.entries(params.providerOptions)) {
          if (typeof value === 'string' || typeof value === 'boolean') {
            pooled.configOptions = await pooled.session.setConfigOption(key, value)
            appliedOptionKeys.push(key)
          }
        }
      }
    }
    return { appliedMode, appliedOptionKeys }
  }

  /**
   * L013: Enforces the cross-protocol global warm-pool session ceiling (`maxPooledSessions = 8`),
   * evicting dead clients first and then the oldest idle sessions while never evicting active runs.
   */
  async enforceWarmPoolCap(maxPooledSessions = DEFAULT_WARM_POOL_MAX_SESSIONS): Promise<string[]> {
    const evicted: string[] = []
    for (const [key, entry] of Array.from(this.pooledSessions.entries())) {
      if (entry.client.isClosed()) {
        this.pooledSessions.delete(key)
        if (entry.idleTimer) clearTimeout(entry.idleTimer)
        evicted.push(key)
      }
    }
    while (this.pooledSessions.size > maxPooledSessions) {
      let oldestIdle: PooledCliSession | null = null
      for (const candidate of this.pooledSessions.values()) {
        if (candidate.inUse) continue
        if (!oldestIdle || candidate.lastUsedAt < oldestIdle.lastUsedAt) {
          oldestIdle = candidate
        }
      }
      if (!oldestIdle) break
      this.pooledSessions.delete(oldestIdle.key)
      if (oldestIdle.idleTimer) clearTimeout(oldestIdle.idleTimer)
      await oldestIdle.session.close().catch(() => undefined)
      if (oldestIdle.ownsClient) {
        await oldestIdle.client.close().catch(() => undefined)
      }
      evicted.push(oldestIdle.key)
    }
    return evicted
  }

  getWarmPoolGovernanceSnapshot(): {
    total: number
    inUse: number
    idle: number
    maxPooledSessions: number
  } {
    let inUse = 0
    for (const entry of this.pooledSessions.values()) {
      if (entry.inUse) inUse += 1
    }
    return {
      total: this.pooledSessions.size,
      inUse,
      idle: this.pooledSessions.size - inUse,
      maxPooledSessions: DEFAULT_WARM_POOL_MAX_SESSIONS
    }
  }
}

export { CliAgentRuntimeHost as AcpAgentRuntimeHost }
