/**
 * L055, L056, L058: MikoBot A2A v0.3/1.0 server/federation bridge, bidirectional
 * Orchestrator MCP scoped-token peer bridge (with AGENTS.md scheduler-decides-executor
 * invariant guard), and MikoBot multi-tenant Project/King/ProjectAppGrant boundary guard.
 *
 * Security invariants:
 * - A2A AgentCard strips secrets and private local paths.
 * - Constant-time Bearer auth + 256 KiB payload limit via `@talex-touch/tuff-intelligence/a2a`.
 * - External peer MCP tokens live in-memory via `SessionTokenRegistry`, clamped monotonically
 *   to `<= workspace-write` and forbidden from calling any approval / budget-extension tool.
 * - Scheduler-decides-executor (`AGENTS.md`): external peer calls NEVER carry
 *   `readSchedulerProfileAuthority`, blocking implicit `codex`/`claude`/`omp` CLI spawns.
 * - Multi-tenant King isolation: only authenticated `local_owner` in `is_main: true` King
 *   project can reach `workspace-write`; members & non-King projects clamp to `read-only`
 *   within their project root, with immediate token revocation on revocation or app revision drift.
 */

import type {
  A2AAgentCard,
  A2AServerHandle,
  A2AStreamEvent,
  A2ATask,
  A2ATaskExecutionContext
} from '@talex-touch/tuff-intelligence/a2a'
import type { IntelligenceInvokeOptions } from '@talex-touch/tuff-intelligence'
import type { SessionPermissionLevel } from '@talex-touch/utils/types/session-orchestration'
import { A2AClient, startA2AServer } from '@talex-touch/tuff-intelligence/a2a'
import {
  clampPermissionCeiling,
  comparePermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { createLogger } from '../../../utils/logger'
import { readSchedulerProfileAuthority } from '../intelligence-invoke-purpose'
import {
  SessionTokenRegistry,
  type IssuedSessionToken,
  type VerifiedSessionTokenRecord
} from '../../mcp-host/session-token-registry'
import {
  sanitizeOutboundText,
  TufferMikoError,
  TufferMikoErrorCode,
  type ImChannelKind
} from './types'

const bridgeLog = createLogger('TufferMiko').child('MikoBotA2ABridge')

/* -------------------------------------------------------------------------- */
/* L055: MikoBot A2A v0.3/1.0 Server Facade & Tuff Federation Adapter         */
/* -------------------------------------------------------------------------- */

export type MikoBotRunnerEvent =
  | { type: 'delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | {
      type: 'tool_event'
      toolName: string
      status: 'started' | 'completed' | 'failed'
      summary?: string
    }
  | {
      type: 'subagent'
      subagentId: string
      status: 'running' | 'completed' | 'canceled'
      summary?: string
    }
  | { type: 'input_required'; prompt: string; secretRef?: string }
  | { type: 'artifact'; name: string; content: string; mimeType?: string }
  | { type: 'completed'; summary: string }

export interface MikoBotAgentRunnerAdapter {
  runTask(input: {
    taskId: string
    sessionId?: string
    prompt: string
    metadata?: Record<string, unknown>
    signal: AbortSignal
  }): AsyncIterable<MikoBotRunnerEvent>
  cancelTask(taskId: string): Promise<void> | void
}

export interface MikoBotA2AServerOptions {
  instanceId: string
  displayName?: string
  version?: string
  token: string
  port?: number
  host?: string
  enabledSkills: readonly { id: string; name: string; description: string; tags?: string[] }[]
  enabledChannels: readonly ImChannelKind[]
  runner: MikoBotAgentRunnerAdapter
}

const MAX_ARTIFACT_BYTES = 64 * 1024

export function buildSanitizedMikoBotAgentCard(input: {
  instanceId: string
  displayName: string
  version: string
  url: string
  enabledSkills: readonly { id: string; name: string; description: string; tags?: string[] }[]
  enabledChannels: readonly ImChannelKind[]
}): A2AAgentCard {
  return {
    name: sanitizeOutboundText(input.displayName, [], true).text,
    description: sanitizeOutboundText(
      `MikoBot A2A Federation Gateway (${input.instanceId})`,
      [],
      true
    ).text,
    url: input.url,
    version: input.version,
    protocolVersion: '1.0.0',
    provider: { organization: 'MikoBot' },
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true
    },
    authentication: {
      schemes: ['Bearer']
    },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills: input.enabledSkills.map((skill) => ({
      id: skill.id,
      name: sanitizeOutboundText(skill.name, [], true).text,
      description: sanitizeOutboundText(skill.description, [], true).text,
      tags: skill.tags ?? ['mikobot']
    })),
    metadata: {
      instanceId: input.instanceId,
      channels: [...input.enabledChannels]
    }
  }
}

/**
 * Starts a standards-compliant A2A v0.3/1.0 HTTP/JSON-RPC + SSE server wrapping a MikoBot
 * AgentRunner. Uses constant-time Bearer auth, 256 KiB payload limits, and abort cascading.
 */
export async function startMikoBotA2AServer(
  options: MikoBotA2AServerOptions
): Promise<A2AServerHandle> {
  const activeSubagentCancels = new Map<string, () => Promise<void>>()

  return startA2AServer({
    host: options.host ?? '127.0.0.1',
    port: options.port ?? 0,
    token: options.token,
    agentCard: (ctx) =>
      buildSanitizedMikoBotAgentCard({
        instanceId: options.instanceId,
        displayName: options.displayName ?? `MikoBot (${options.instanceId})`,
        version: options.version ?? '1.0.0',
        url: ctx.url,
        enabledSkills: options.enabledSkills,
        enabledChannels: options.enabledChannels
      }),
    executor: async (ctx: A2ATaskExecutionContext) => {
      const taskId = ctx.task.id
      const prompt = ctx.message.parts
        .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
        .map((p) => p.text)
        .join('\n')

      const onAbort = () => {
        void Promise.resolve(options.runner.cancelTask(taskId)).catch((err) => {
          bridgeLog.warn('MikoBot runner cancelTask error', { meta: { taskId }, error: err })
        })
      }
      ctx.signal.addEventListener('abort', onAbort, { once: true })
      activeSubagentCancels.set(taskId, async () => {
        await options.runner.cancelTask(taskId)
      })

      ctx.updateStatus('working')
      let accumulated = ''
      let artifactIndex = 0
      let enteredInputRequired = false

      try {
        for await (const event of options.runner.runTask({
          taskId,
          sessionId: ctx.task.sessionId,
          prompt,
          metadata: ctx.message.metadata,
          signal: ctx.signal
        })) {
          if (ctx.signal.aborted) {
            ctx.updateStatus('canceled', undefined, { final: true })
            return
          }

          if (event.type === 'delta') {
            const safeDelta = sanitizeOutboundText(event.text).text
            accumulated += safeDelta
            ctx.addArtifact({
              artifactId: `${taskId}-stream`,
              name: 'response',
              index: 0,
              append: artifactIndex > 0,
              parts: [{ type: 'text', text: safeDelta }]
            })
            artifactIndex += 1
          } else if (event.type === 'reasoning_delta') {
            ctx.updateStatus('working', {
              role: 'agent',
              parts: [
                {
                  type: 'data',
                  data: {
                    kind: 'reasoning_delta',
                    text: sanitizeOutboundText(event.text).text
                  }
                }
              ]
            })
          } else if (event.type === 'tool_event') {
            ctx.updateStatus('working', {
              role: 'agent',
              parts: [
                {
                  type: 'data',
                  data: {
                    kind: 'tool_event',
                    toolName: event.toolName,
                    status: event.status,
                    summary: event.summary ? sanitizeOutboundText(event.summary).text : undefined
                  }
                }
              ]
            })
          } else if (event.type === 'subagent') {
            ctx.updateStatus('working', {
              role: 'agent',
              parts: [
                {
                  type: 'data',
                  data: {
                    kind: 'subagent',
                    subagentId: event.subagentId,
                    status: event.status,
                    summary: event.summary ? sanitizeOutboundText(event.summary).text : undefined
                  }
                }
              ]
            })
          } else if (event.type === 'input_required') {
            enteredInputRequired = true
            ctx.updateStatus(
              'input-required',
              {
                role: 'agent',
                parts: [
                  {
                    type: 'text',
                    text: sanitizeOutboundText(event.prompt).text
                  }
                ],
                metadata: event.secretRef
                  ? { kind: 'secret-input-required', secretRef: event.secretRef }
                  : { kind: 'human-input-required' }
              },
              { final: true }
            )
            return
          } else if (event.type === 'artifact') {
            const safeContent = sanitizeOutboundText(event.content).text
            const bounded =
              Buffer.byteLength(safeContent, 'utf8') > MAX_ARTIFACT_BYTES
                ? Buffer.from(safeContent, 'utf8').subarray(0, MAX_ARTIFACT_BYTES).toString('utf8')
                : safeContent
            ctx.addArtifact({
              artifactId: `${taskId}-art-${artifactIndex}`,
              name: event.name,
              parts: [{ type: 'text', text: bounded }],
              metadata: event.mimeType ? { mimeType: event.mimeType } : undefined
            })
            artifactIndex += 1
          } else if (event.type === 'completed') {
            accumulated = sanitizeOutboundText(event.summary).text || accumulated
          }
        }

        if (!enteredInputRequired && !ctx.signal.aborted) {
          ctx.updateStatus(
            'completed',
            {
              role: 'agent',
              parts: [{ type: 'text', text: accumulated }]
            },
            { final: true }
          )
        }
      } catch (error) {
        if (ctx.signal.aborted) {
          ctx.updateStatus('canceled', undefined, { final: true })
          return
        }
        ctx.updateStatus(
          'failed',
          {
            role: 'agent',
            parts: [
              {
                type: 'text',
                text: sanitizeOutboundText(error instanceof Error ? error.message : String(error))
                  .text
              }
            ]
          },
          { final: true }
        )
      } finally {
        ctx.signal.removeEventListener('abort', onAbort)
        activeSubagentCancels.delete(taskId)
      }
    }
  })
}

export interface MikoBotFederatedEnvironmentDescriptor {
  environmentId: string
  kind: 'mikobot-a2a'
  baseUrl: string
  healthy: boolean
  agentCard: A2AAgentCard | null
  skills: readonly string[]
  channels: readonly string[]
  lastCheckedAt: number
}

/**
 * Tuff-side federation adapter consuming `A2AClient` to register MikoBot as a first-class
 * remote execution environment (`environmentId: 'mikobot:<id>'`) instead of returning empty
 * executors for non-local environments.
 */
export class MikoBotFederationAdapter {
  private readonly client: A2AClient
  private cachedCard: A2AAgentCard | null = null
  private lastHealthy = false
  private lastCheckedAt = 0

  constructor(
    private readonly options: {
      environmentId: string
      baseUrl: string
      token: string
      allowHttpLoopback?: boolean
      client?: A2AClient
    }
  ) {
    this.client =
      options.client ??
      new A2AClient({
        baseUrl: options.baseUrl,
        token: options.token,
        allowHttpLoopback: options.allowHttpLoopback ?? true
      })
  }

  async probeAndDescribe(signal?: AbortSignal): Promise<MikoBotFederatedEnvironmentDescriptor> {
    try {
      const card = await this.client.discoverAgentCard({ signal })
      this.cachedCard = card
      this.lastHealthy = true
      this.lastCheckedAt = Date.now()
      const channels = Array.isArray(card.metadata?.channels)
        ? card.metadata.channels.filter((c): c is string => typeof c === 'string')
        : []
      return {
        environmentId: this.options.environmentId,
        kind: 'mikobot-a2a',
        baseUrl: this.options.baseUrl,
        healthy: true,
        agentCard: card,
        skills: card.skills.map((s) => s.id),
        channels,
        lastCheckedAt: this.lastCheckedAt
      }
    } catch {
      this.lastHealthy = false
      this.lastCheckedAt = Date.now()
      return {
        environmentId: this.options.environmentId,
        kind: 'mikobot-a2a',
        baseUrl: this.options.baseUrl,
        healthy: false,
        agentCard: this.cachedCard,
        skills: this.cachedCard?.skills.map((s) => s.id) ?? [],
        channels: [],
        lastCheckedAt: this.lastCheckedAt
      }
    }
  }

  async delegateTask(input: {
    taskId?: string
    sessionId?: string
    prompt: string
    metadata?: Record<string, unknown>
    signal?: AbortSignal
  }): Promise<A2ATask> {
    return this.client.sendTask(
      {
        id: input.taskId ?? `miko_task_${randomUUID()}`,
        sessionId: input.sessionId,
        message: {
          role: 'user',
          parts: [{ type: 'text', text: input.prompt }],
          metadata: input.metadata
        }
      },
      { signal: input.signal }
    )
  }

  streamTask(input: {
    taskId?: string
    sessionId?: string
    prompt: string
    metadata?: Record<string, unknown>
    signal?: AbortSignal
  }): AsyncIterable<A2AStreamEvent> {
    return this.client.sendTaskSubscribe(
      {
        id: input.taskId ?? `miko_task_${randomUUID()}`,
        sessionId: input.sessionId,
        message: {
          role: 'user',
          parts: [{ type: 'text', text: input.prompt }],
          metadata: input.metadata
        }
      },
      { signal: input.signal }
    )
  }

  async cancelTask(taskId: string, signal?: AbortSignal): Promise<A2ATask> {
    return this.client.cancelTask({ id: taskId }, { signal })
  }

  isHealthy(): boolean {
    return this.lastHealthy
  }
}

/* -------------------------------------------------------------------------- */
/* L056: Bidirectional MCP Peer Bridge & Scheduler-Decides-Executor Guard     */
/* -------------------------------------------------------------------------- */

const FORBIDDEN_EXTERNAL_MCP_TOOLS = new Set([
  'tuff_approve_permission',
  'tuff_resolve_permission_approval',
  'tuff_extend_budget',
  'tuff_human_inbox_approve',
  'tuff_vault_export_secret'
])

const THIRD_PARTY_CLI_PROVIDER_PATTERNS = /\b(codex|claude-code|claude|omp|oh-my-pi)\b/i

export interface ExternalPeerRegistration {
  peerId: string
  issuedToken: IssuedSessionToken
  maxBudgetCalls: number
  callsUsed: number
  workspaceRoot?: string
  projectId?: string
  appRevision?: string
}

export interface PeerModelRouteDecision {
  executor: 'tuff-endpoint-reuse'
  spawnedCliBinary: false
  model: string
  endpointProviderId: 'codex-config' | 'claude-config' | 'omp-config' | 'tuff-default'
}

/**
 * Enforces `AGENTS.md` Runtime Invariant ("The scheduler decides the executor") for
 * any model request entering Tuff from an external peer (MikoBot / Tuffer / MCP / A2A):
 * - External callers can NEVER carry Main-only `readSchedulerProfileAuthority`.
 * - Even if the requested model/provider names `codex`, `claude`, or `omp`, execution
 *   strictly routes to HTTP config endpoint reuse (`*-config`) and NEVER spawns a CLI binary.
 */
export function enforceExternalPeerSchedulerInvariant(input: {
  model: string
  providerHint?: string
  invokeOptions?: IntelligenceInvokeOptions
}): PeerModelRouteDecision {
  const authority = readSchedulerProfileAuthority(input.invokeOptions)
  if (authority && authority.startsWith('profile:cli:')) {
    throw new TufferMikoError(
      TufferMikoErrorCode.SCHEDULER_INVARIANT_VIOLATION,
      'External peer invocations must never carry third-party CLI scheduler authority'
    )
  }

  const rawMetaProfile = input.invokeOptions?.metadata?.profileId
  if (typeof rawMetaProfile === 'string' && rawMetaProfile.startsWith('profile:cli:')) {
    throw new TufferMikoError(
      TufferMikoErrorCode.SCHEDULER_INVARIANT_VIOLATION,
      `External peer cannot request third-party CLI scheduler profile "${rawMetaProfile}"`
    )
  }

  const combined = `${input.providerHint ?? ''} ${input.model}`.toLowerCase()
  let endpointProviderId: PeerModelRouteDecision['endpointProviderId'] = 'tuff-default'
  if (combined.includes('codex')) {
    endpointProviderId = 'codex-config'
  } else if (combined.includes('claude')) {
    endpointProviderId = 'claude-config'
  } else if (combined.includes('omp') || combined.includes('oh-my-pi')) {
    endpointProviderId = 'omp-config'
  } else if (THIRD_PARTY_CLI_PROVIDER_PATTERNS.test(combined)) {
    endpointProviderId = 'tuff-default'
  }

  return {
    executor: 'tuff-endpoint-reuse',
    spawnedCliBinary: false,
    model: input.model,
    endpointProviderId
  }
}

export class MikoBotMcpPeerBridge {
  private readonly peersByTokenId = new Map<string, ExternalPeerRegistration>()
  private readonly tokenIdByPeerId = new Map<string, string>()

  constructor(private readonly tokenRegistry: SessionTokenRegistry = new SessionTokenRegistry()) {}

  issuePeerToken(input: {
    peerId: string
    environmentId: string
    requestedPermission: SessionPermissionLevel
    maxHopDepth?: number
    maxBudgetCalls?: number
    workspaceRoot?: string
    projectId?: string
    appRevision?: string
  }): IssuedSessionToken {
    // External peers are monotonically clamped to at most `workspace-write` (never `full`).
    const effectiveCeiling = clampPermissionCeiling(input.requestedPermission, 'workspace-write')
    if (comparePermissionLevel(input.requestedPermission, effectiveCeiling) > 0) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PERMISSION_ESCALATION_FORBIDDEN,
        `External peer ${input.peerId} cannot request permission "${input.requestedPermission}" above "workspace-write"`
      )
    }

    // Revoke previous token for the same peerId cleanly.
    const existingTokenId = this.tokenIdByPeerId.get(input.peerId)
    if (existingTokenId) {
      this.revokePeer(input.peerId)
    }

    const issued = this.tokenRegistry.issueToken({
      callerSessionId: `peer:${input.peerId}`,
      callerRunId: `peer-run:${randomUUID()}`,
      permissionCeiling: effectiveCeiling,
      hopDepth: Math.max(1, input.maxHopDepth ?? 1),
      runGroupId: `federation:${input.peerId}`,
      environmentId: input.environmentId
    })

    this.peersByTokenId.set(issued.tokenId, {
      peerId: input.peerId,
      issuedToken: issued,
      maxBudgetCalls: Math.max(1, input.maxBudgetCalls ?? 64),
      callsUsed: 0,
      workspaceRoot: input.workspaceRoot,
      projectId: input.projectId,
      appRevision: input.appRevision
    })
    this.tokenIdByPeerId.set(input.peerId, issued.tokenId)
    return issued
  }

  authorizeToolCall(input: {
    bearerToken: string
    toolName: string
    requiredPermission: SessionPermissionLevel
    targetPath?: string
  }): { record: VerifiedSessionTokenRecord; registration: ExternalPeerRegistration } {
    if (FORBIDDEN_EXTERNAL_MCP_TOOLS.has(input.toolName)) {
      throw new TufferMikoError(
        TufferMikoErrorCode.HUMAN_APPROVAL_REQUIRED,
        `External MCP peers are forbidden from invoking human-only tool "${input.toolName}"`
      )
    }

    const verified = this.tokenRegistry.verifyDetailed(input.bearerToken)
    if (!verified) {
      throw new TufferMikoError(
        TufferMikoErrorCode.UNAUTHORIZED,
        'Invalid or revoked external MCP peer token'
      )
    }

    const registration = this.peersByTokenId.get(verified.tokenId)
    if (!registration) {
      throw new TufferMikoError(
        TufferMikoErrorCode.UNAUTHORIZED,
        'Peer token registration not found'
      )
    }

    if (comparePermissionLevel(input.requiredPermission, verified.scope.permissionCeiling) > 0) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PERMISSION_ESCALATION_FORBIDDEN,
        `Tool "${input.toolName}" requires "${input.requiredPermission}" exceeding peer ceiling "${verified.scope.permissionCeiling}"`
      )
    }

    if (registration.callsUsed >= registration.maxBudgetCalls) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PERMISSION_ESCALATION_FORBIDDEN,
        `Peer ${registration.peerId} exhausted call budget (${registration.maxBudgetCalls})`
      )
    }

    if (input.targetPath && registration.workspaceRoot) {
      assertPathWithinWorkspace(input.targetPath, registration.workspaceRoot)
    }

    registration.callsUsed += 1
    return { record: verified, registration }
  }

  revokePeer(peerId: string): boolean {
    const tokenId = this.tokenIdByPeerId.get(peerId)
    if (!tokenId) return false
    const reg = this.peersByTokenId.get(tokenId)
    reg?.issuedToken.revoke()
    this.peersByTokenId.delete(tokenId)
    this.tokenIdByPeerId.delete(peerId)
    return true
  }

  revokeAllPeers(): number {
    const ids = [...this.tokenIdByPeerId.keys()]
    for (const id of ids) {
      this.revokePeer(id)
    }
    return ids.length
  }

  buildMikoBotMcpPreset(
    endpointUrl: string,
    tokenEnvVar = 'TUFF_MCP_PEER_TOKEN'
  ): Record<string, unknown> {
    return {
      name: 'tuff-local-mcp',
      transport: 'streamable-http',
      url: endpointUrl,
      headers: {
        Authorization: `Bearer \${${tokenEnvVar}}`
      },
      reconnectOnDisconnect: true,
      refreshToolsOnReconnect: true
    }
  }
}

/* -------------------------------------------------------------------------- */
/* L058: Multi-Tenant Project/King/ProjectAppGrant Boundary Guard             */
/* -------------------------------------------------------------------------- */

export type MikoBotPrincipalKind = 'local_owner' | 'oidc_admin' | 'project_member'

export interface MikoBotPrincipalAssertion {
  /** Signed/verified by authenticated gateway — NEVER derived from chat message text. */
  authenticatedByGateway: boolean
  principalId: string
  kind: MikoBotPrincipalKind
  projectId: string
  isMainKingProject: boolean
  projectWorkspaceRoot: string
  memberActive: boolean
  appGrant?: {
    appId: string
    pinnedRevision: string
    currentRevision: string
  }
}

export interface TenantBoundaryResolution {
  allowed: boolean
  effectivePermissionCeiling: SessionPermissionLevel
  requiresHostWriteConfirmation: boolean
  confinedWorkspaceRoot: string
  denyCode?: string
  denyReason?: string
}

export function assertPathWithinWorkspace(targetPath: string, workspaceRoot: string): string {
  const resolvedRoot = path.resolve(workspaceRoot)
  const resolvedTarget = path.resolve(resolvedRoot, targetPath)
  const rel = path.relative(resolvedRoot, resolvedTarget)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new TufferMikoError(
      TufferMikoErrorCode.SCOPE_ISOLATION_VIOLATION,
      'Requested path escapes confined project workspace boundary'
    )
  }
  return resolvedTarget
}

export class MikoBotTenantBoundaryGuard {
  constructor(private readonly peerBridge?: MikoBotMcpPeerBridge) {}

  evaluate(
    assertion: MikoBotPrincipalAssertion,
    options: {
      peerId?: string
      requestedPermission?: SessionPermissionLevel
      requestedPath?: string
      previousProjectId?: string
    } = {}
  ): TenantBoundaryResolution {
    const revokeIfBound = () => {
      if (options.peerId && this.peerBridge) {
        this.peerBridge.revokePeer(options.peerId)
      }
    }

    if (!assertion.authenticatedByGateway) {
      revokeIfBound()
      return {
        allowed: false,
        effectivePermissionCeiling: 'read-only',
        requiresHostWriteConfirmation: true,
        confinedWorkspaceRoot: assertion.projectWorkspaceRoot,
        denyCode: TufferMikoErrorCode.UNAUTHORIZED,
        denyReason: 'Unauthenticated principal assertion rejected fail-closed'
      }
    }

    if (!assertion.memberActive) {
      revokeIfBound()
      return {
        allowed: false,
        effectivePermissionCeiling: 'read-only',
        requiresHostWriteConfirmation: true,
        confinedWorkspaceRoot: assertion.projectWorkspaceRoot,
        denyCode: TufferMikoErrorCode.UNAUTHORIZED,
        denyReason: 'Project membership has been revoked'
      }
    }

    if (options.previousProjectId && options.previousProjectId !== assertion.projectId) {
      revokeIfBound()
      return {
        allowed: false,
        effectivePermissionCeiling: 'read-only',
        requiresHostWriteConfirmation: true,
        confinedWorkspaceRoot: assertion.projectWorkspaceRoot,
        denyCode: TufferMikoErrorCode.SCOPE_ISOLATION_VIOLATION,
        denyReason: 'Project context changed mid-session; scoped token revoked'
      }
    }

    if (
      assertion.appGrant &&
      assertion.appGrant.pinnedRevision !== assertion.appGrant.currentRevision
    ) {
      revokeIfBound()
      return {
        allowed: false,
        effectivePermissionCeiling: 'read-only',
        requiresHostWriteConfirmation: true,
        confinedWorkspaceRoot: assertion.projectWorkspaceRoot,
        denyCode: TufferMikoErrorCode.PLUGIN_REVISION_DRIFT,
        denyReason: `ProjectAppGrant revision drift for ${assertion.appGrant.appId}`
      }
    }

    const isKingOwner = assertion.kind === 'local_owner' && assertion.isMainKingProject
    const effectivePermissionCeiling: SessionPermissionLevel = isKingOwner
      ? 'workspace-write'
      : 'read-only'

    if (
      options.requestedPermission &&
      comparePermissionLevel(options.requestedPermission, effectivePermissionCeiling) > 0
    ) {
      return {
        allowed: false,
        effectivePermissionCeiling,
        requiresHostWriteConfirmation: true,
        confinedWorkspaceRoot: assertion.projectWorkspaceRoot,
        denyCode: TufferMikoErrorCode.PERMISSION_ESCALATION_FORBIDDEN,
        denyReason: `Principal (${assertion.kind}, king=${assertion.isMainKingProject}) clamped to ${effectivePermissionCeiling}`
      }
    }

    if (options.requestedPath) {
      if (!assertion.projectWorkspaceRoot || !assertion.projectWorkspaceRoot.trim()) {
        return {
          allowed: false,
          effectivePermissionCeiling,
          requiresHostWriteConfirmation: true,
          confinedWorkspaceRoot: '',
          denyCode: TufferMikoErrorCode.SCOPE_ISOLATION_VIOLATION,
          denyReason: 'Missing project workspace root; refusing fallback to host workspace'
        }
      }
      try {
        assertPathWithinWorkspace(options.requestedPath, assertion.projectWorkspaceRoot)
      } catch (err) {
        return {
          allowed: false,
          effectivePermissionCeiling,
          requiresHostWriteConfirmation: true,
          confinedWorkspaceRoot: assertion.projectWorkspaceRoot,
          denyCode: TufferMikoErrorCode.SCOPE_ISOLATION_VIOLATION,
          denyReason: err instanceof Error ? err.message : 'Workspace escape blocked'
        }
      }
    }

    return {
      allowed: true,
      effectivePermissionCeiling,
      requiresHostWriteConfirmation: true,
      confinedWorkspaceRoot: assertion.projectWorkspaceRoot
    }
  }
}
