/**
 * Tuff as a local MCP server.
 *
 * The `pi` extension already lets a model running *on this machine* call Tuff
 * tools; this module does the same for agents running elsewhere — an editor, a
 * terminal agent, anything that speaks MCP — by binding one loopback endpoint
 * on the user's behalf.
 *
 * Three rules shape it:
 *
 * - **The gate is shared, never forked.** Calls land in the same confirmation
 *   prompt the home conversation uses, driven by the same pending map in
 *   `toolGatewayModule`. An external client gets no quieter path than a local
 *   one, and the standing `full` grant applies to both or to neither.
 * - **Off is the default.** The listener only exists once the user turns it on,
 *   and tools that write, open or run start disabled even then.
 * - **The address is stable.** A client config is written once into someone
 *   else's editor, so the port is the user's, persisted, and a port that cannot
 *   be bound is reported rather than silently swapped for a random one.
 */

import type { MaybePromise, ModuleInitContext } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type {
  McpHostState,
  McpHostToolView
} from '@talex-touch/utils/transport/sdk/domains/mcp-host'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import type {
  McpCallOutcome,
  McpResourceContent,
  McpResourceDescriptor,
  McpToolDescriptor
} from './mcp-host-protocol'
import type {
  McpHostAuthContext,
  McpHostServerHandle,
  McpHostServerOptions
} from './mcp-host-server'
import type { McpHostSettings } from './mcp-host-settings'
import type { OrchestrationMcpDispatcher } from './orchestrator-mcp-tools'
import type { SessionTokenScope } from './session-token-registry'
import type { ToolResult } from '../tool-gateway/tool-registry'
import { randomBytes, createHash } from 'node:crypto'
import { McpHostEvents } from '@talex-touch/utils/transport/sdk/domains/mcp-host'
import { StorageList } from '@talex-touch/utils/common/storage/constants'
import {
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  ORCHESTRATION_PROTOCOL_VERSION,
  SessionOrchestrationErrorCode
} from '@talex-touch/utils/types/session-orchestration'
import { app } from 'electron'
import { isSessionOrchestrationEnabled } from '../../../shared/beta-features'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import {
  McpHostFailureCode,
  mcpHostListenFailure,
  mcpHostUnsavedStartFailure
} from '../../../shared/mcp-host-failure'
import { createLogger } from '../../utils/logger'
import { resolveRuntimeRootPath } from '../../utils/app-root-path'
import {
  getSecureStoreValue,
  isSecureStoreAvailable,
  setSecureStoreValue
} from '../../utils/secure-store'
import { getMainConfig, saveMainConfigDurable, waitForMainStorageReady } from '../storage'
import { aiOrchestratorStore } from '../ai/ai-orchestrator-store'
import { BaseModule } from '../abstract-base-module'
import { secretVaultModule } from '../secret-vault'
import { toolGatewayModule } from '../tool-gateway'
import { truncateForModel } from '../tool-gateway/tool-registry'
import {
  DEFAULT_MCP_HOST_SETTINGS,
  normalizeMcpHostSettings,
  resolveMcpHostPort
} from './mcp-host-settings'
import { startMcpHostServer } from './mcp-host-server'
import { createMcpHostToolset, stableStringify } from './mcp-host-tools'
import {
  executeOrchestrationMcpTool,
  isOrchestrationMcpTool,
  listOrchestrationResources,
  readOrchestrationResource,
  selectOrchestrationMcpToolSpecs
} from './orchestrator-mcp-tools'
import { SessionTokenRegistry, validateSessionTokenScope } from './session-token-registry'

export * from './mcp-host-protocol'
export * from './mcp-host-server'
export * from './mcp-host-settings'
export * from './mcp-host-tools'
export * from './orchestrator-mcp-tools'
export * from './session-token-registry'

const mcpHostLog = createLogger('mcp-host')

/** Told to every client on `initialize`; the gate is not discoverable otherwise. */
const MCP_HOST_INSTRUCTIONS =
  "Tools run on the user's machine through Tuff, and every call is shown to them for approval first. " +
  'A call can therefore come back saying the user declined — that is a normal answer, not a transport failure.'

/** Told to internal managed sessions on `initialize`; points to the versioned guide resource. */
const ORCHESTRATION_MCP_INSTRUCTIONS =
  `Tuff Orchestrator MCP (v${ORCHESTRATION_PROTOCOL_VERSION}). ` +
  `Read ${ORCHESTRATION_GUIDE_RESOURCE_URI} via resources/read for the active orchestration contract. ` +
  'Use async delegation (tuff_task_delegate) and wait for reactive wakeup instead of polling tuff_task_status. ' +
  'Caller identity and permission ceiling are enforced server-side from your session token.'

export interface McpHostModuleOptions {
  /** Optional preferred port for internal on-demand orchestration starts (e.g. `0` in tests). */
  internalPort?: number
  /** Optional override for reading the `sessionOrchestration` beta flag. */
  isSessionOrchestrationEnabled?: () => boolean
}

export interface ResumedOrchestrationSessionEndpoint {
  url: string
  port: number
  scope: Readonly<SessionTokenScope>
}

export interface IssuedOrchestrationSessionEndpoint {
  url: string
  port: number
  token: string
  tokenId: string
  scope: Readonly<SessionTokenScope>
  revoke: () => void
}

function isAddrInUseError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'EADDRINUSE'
  )
}

export class McpHostModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('McpHost')

  private disposers: Array<() => void> = []
  private handle: McpHostServerHandle | null = null
  private starting: Promise<McpHostServerHandle | null> | null = null
  private stopping: Promise<void> | null = null
  private settings: McpHostSettings = { ...DEFAULT_MCP_HOST_SETTINGS }
  /** Set once the persisted document has actually been read. */
  private loaded = false
  /** The in-flight read, so overlapping callers share one. */
  private loading: Promise<void> | null = null
  /**
   * Approvals the user remembered, for this launch only — same lifetime as the
   * gateway's set, which is cleared when a conversation starts.
   *
   * The key is the tool plus a digest of its exact arguments. That is narrower
   * on purpose: the gateway keys `tuff_read_file` by the resolved path, and the
   * fallback here cannot resolve anything, so a blanket per-tool key would let
   * one remembered yes cover every later read. Narrower is the safe direction
   * for a caller that nothing else vouches for.
   */
  private readonly remembered = new Set<string>()
  /**
   * The bearer token, held in memory only.
   *
   * `apps/core-app/AGENTS.md` forbids writing a token into ordinary JSON, so the
   * settings document carries no credential at all: this lives in the secure
   * store under {@link MCP_HOST_TOKEN_REF}.
   */
  private token = ''
  private lastError: string | undefined
  private toolset: ReturnType<typeof createMcpHostToolset> | null = null
  private readonly sessionTokens = new SessionTokenRegistry()
  private orchestrationDispatcher: OrchestrationMcpDispatcher | null = null
  private sessionOrchestrationEnabledCheck: (() => boolean) | null = null
  private readonly internalPortOverride?: number

  constructor(options: McpHostModuleOptions = {}) {
    super(McpHostModule.key, { create: false })
    this.internalPortOverride = options.internalPort
    this.sessionOrchestrationEnabledCheck = options.isSessionOrchestrationEnabled ?? null
  }

  setOrchestrationDispatcher(dispatcher: OrchestrationMcpDispatcher | null): void {
    this.orchestrationDispatcher = dispatcher
  }

  getOrchestrationDispatcher(): OrchestrationMcpDispatcher | null {
    return this.orchestrationDispatcher
  }

  setSessionOrchestrationEnabledCheck(check: (() => boolean) | null): void {
    this.sessionOrchestrationEnabledCheck = check
  }

  isSessionOrchestrationEnabled(): boolean {
    if (this.sessionOrchestrationEnabledCheck) {
      return this.sessionOrchestrationEnabledCheck() === true
    }
    try {
      const settings = getMainConfig(StorageList.APP_SETTING) as Record<string, unknown>
      return isSessionOrchestrationEnabled(settings)
    } catch {
      return false
    }
  }

  isOrchestrationAvailable(): boolean {
    return this.isSessionOrchestrationEnabled() && this.orchestrationDispatcher !== null
  }

  getActiveOrchestrationTokenCount(): number {
    return this.sessionTokens.getActiveCount()
  }

  getRegisteredOrchestrationTokenCount(): number {
    return this.sessionTokens.size
  }

  /**
   * Issues a memory-only ephemeral Bearer token bound to `scope` and ensures the
   * loopback HTTP server is listening (starting it on-demand even when the external
   * MCP Host toggle is off). Fails closed when `sessionOrchestration` is disabled
   * or no {@link OrchestrationMcpDispatcher} is bound.
   */
  async issueOrchestrationSessionToken(
    scope: SessionTokenScope
  ): Promise<IssuedOrchestrationSessionEndpoint> {
    if (!this.isSessionOrchestrationEnabled()) {
      throw new Error(
        `${SessionOrchestrationErrorCode.Disabled}: Session orchestration beta feature is disabled`
      )
    }
    if (!this.orchestrationDispatcher) {
      throw new Error(
        `${SessionOrchestrationErrorCode.Disabled}: Orchestration MCP dispatcher is not registered`
      )
    }

    const validatedScope = validateSessionTokenScope(scope)
    // Register the token BEFORE starting/reusing the listener so a concurrent
    // revocation of another session cannot race and close the listener out from under us.
    const issued = this.sessionTokens.issueToken(validatedScope)
    let handle: McpHostServerHandle | null
    try {
      handle = await this.startListener('internal')
    } catch (error) {
      issued.revoke()
      throw error
    }
    if (!handle) {
      issued.revoke()
      throw new Error('Failed to start loopback MCP host listener for orchestration session')
    }

    const revoke = (): void => {
      issued.revoke()
      void this.maybeStopIdleInternalListener()
    }

    return {
      url: handle.url,
      port: handle.port,
      token: issued.token,
      tokenId: issued.tokenId,
      scope: issued.scope,
      revoke
    }
  }

  /**
   * Suspends an orchestration session token between turns of a warm pooled CLI
   * session so idle CLI processes cannot invoke Orchestrator MCP (HTTP 401),
   * while preserving the bound loopback listener and stable MCP fingerprint.
   */
  suspendOrchestrationSessionToken(tokenId: string, expectedRunId?: string): boolean {
    return this.sessionTokens.suspendToken(tokenId, expectedRunId)
  }

  /**
   * Resumes a suspended orchestration session token for a new run on the exact
   * same session authority. Fails closed (returns `null`) if orchestration is
   * disabled, the listener cannot be reached, or any authority field changed.
   */
  async resumeOrchestrationSessionToken(
    tokenId: string,
    scope: SessionTokenScope
  ): Promise<ResumedOrchestrationSessionEndpoint | null> {
    if (!this.isSessionOrchestrationEnabled() || !this.orchestrationDispatcher) {
      return null
    }
    const handle = this.handle ?? (await this.startListener('internal').catch(() => null))
    if (!handle) return null
    const resumedScope = this.sessionTokens.resumeTokenForRun(tokenId, scope)
    if (!resumedScope) return null
    return {
      url: handle.url,
      port: handle.port,
      scope: resumedScope
    }
  }

  revokeOrchestrationSessionTokens(sessionId: string): number {
    const revoked = this.sessionTokens.revokeBySession(sessionId)
    if (revoked > 0) {
      void this.maybeStopIdleInternalListener()
    }
    return revoked
  }

  revokeOrchestrationRunTokens(runId: string): number {
    const revoked = this.sessionTokens.revokeByRun(runId)
    if (revoked > 0) {
      void this.maybeStopIdleInternalListener()
    }
    return revoked
  }

  revokeAllOrchestrationTokens(): number {
    const revoked = this.sessionTokens.revokeAll()
    if (revoked > 0) {
      void this.maybeStopIdleInternalListener()
    }
    return revoked
  }

  private ensureToolset(): ReturnType<typeof createMcpHostToolset> {
    this.toolset ??= createMcpHostToolset({
      registry: toolGatewayModule.createRegistry(),
      secretVault: secretVaultModule.getService(),
      isSecretVaultEnabled: () => secretVaultModule.isBetaEnabled(),
      listImportedSkills: async () => {
        const items = await aiOrchestratorStore.listImportedItems()
        return (
          items
            // Only what the user activated: an imported row that is switched off is
            // not merely unlisted in the home conversation, and must not become
            // readable here just because a different surface asked.
            .filter((item) => Boolean(item.contentRef) && item.active === true)
            .map((item) => ({
              id: item.id,
              name: item.name || item.id,
              description: item.alias ?? ''
            }))
        )
      }
    })
    return this.toolset
  }

  /**
   * The tools this host currently offers for `auth`. Read per request so
   * switching a tool or beta flag off takes effect immediately, and external
   * static-token callers NEVER see internal orchestration tools.
   *
   * Orchestration callers receive the T3-pruned minimal surface (6 core tools +
   * contextual optional tools from `resolveToolExposureContext`).
   */
  private async listExposedTools(auth?: McpHostAuthContext): Promise<McpToolDescriptor[]> {
    if (auth?.kind === 'orchestration-session') {
      if (!this.isOrchestrationAvailable()) return []
      const exposure = this.orchestrationDispatcher?.resolveToolExposureContext
        ? await this.orchestrationDispatcher.resolveToolExposureContext(auth.scope)
        : undefined
      return selectOrchestrationMcpToolSpecs(exposure)
    }
    const toolset = this.ensureToolset()
    return toolset.specs
      .filter((spec) => this.isToolEnabled(spec.name, spec.defaultEnabled))
      .map((spec) => ({
        name: spec.name,
        description: spec.description,
        inputSchema: spec.inputSchema
      }))
  }

  private async canCallExposedTool(name: string, auth?: McpHostAuthContext): Promise<boolean> {
    if (auth?.kind === 'orchestration-session') {
      return this.isOrchestrationAvailable() && isOrchestrationMcpTool(name)
    }
    const exposed = await this.listExposedTools(auth)
    return exposed.some((tool) => tool.name === name)
  }

  private listExposedResources(auth: McpHostAuthContext): McpResourceDescriptor[] | undefined {
    if (auth.kind === 'orchestration-session' && this.isOrchestrationAvailable()) {
      return listOrchestrationResources()
    }
    return undefined
  }

  private async readExposedResource(
    uri: string,
    signal: AbortSignal,
    auth: McpHostAuthContext
  ): Promise<McpResourceContent | null> {
    if (
      auth.kind !== 'orchestration-session' ||
      !this.isOrchestrationAvailable() ||
      !this.orchestrationDispatcher
    ) {
      return null
    }
    return await readOrchestrationResource(uri, auth.scope, this.orchestrationDispatcher, signal)
  }

  private getInstructions(auth: McpHostAuthContext): string {
    return auth.kind === 'orchestration-session'
      ? ORCHESTRATION_MCP_INSTRUCTIONS
      : MCP_HOST_INSTRUCTIONS
  }

  private isToolEnabled(name: string, fallback: boolean): boolean {
    const override = this.settings.tools[name]
    return typeof override === 'boolean' ? override : fallback
  }

  private isEnabled(): boolean {
    return this.settings.enabled === true
  }

  /**
   * Runs one call for the authenticated caller. Internal orchestration tokens
   * route strictly to {@link executeOrchestrationMcpTool} with their server-bound
   * scope; external static tokens route strictly to the user-enabled host tools.
   */
  private async callTool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    auth?: McpHostAuthContext
  ): Promise<McpCallOutcome> {
    if (auth?.kind === 'orchestration-session') {
      if (!this.isOrchestrationAvailable() || !this.orchestrationDispatcher) {
        return {
          output: `${SessionOrchestrationErrorCode.Disabled}: Session orchestration is unavailable.`,
          isError: true
        }
      }
      if (!isOrchestrationMcpTool(name)) {
        return { output: `Unknown tool: ${name}`, isError: true }
      }
      return await executeOrchestrationMcpTool(
        name,
        args,
        auth.scope,
        this.orchestrationDispatcher,
        signal
      )
    }

    if (isOrchestrationMcpTool(name)) {
      return { output: `Unknown tool: ${name}`, isError: true }
    }

    const toolset = this.ensureToolset()
    if (toolset.isVaultTool(name)) {
      if (!toolset.isSecretVaultEnabled()) {
        return {
          output: 'VAULT_DISABLED: Secret Vault is disabled in Tuff settings.',
          isError: true
        }
      }
      if (!this.isToolEnabled(name, false)) {
        return { output: `Tool ${name} is switched off in Tuff settings.`, isError: true }
      }
      // Secret Vault owns its independent gate (prompt window / Touch ID / Kill-Switch / KEK).
      // Never route through toolGatewayModule.requestConfirmation so tool-gateway `full` mode
      // can NEVER bypass Secret Vault protection.
      return await toolset.executeVaultTool(name, args, signal)
    }

    const tool = toolset.resolve(name)
    if (!tool) return { output: `Unknown tool: ${name}`, isError: true }

    if (
      !this.isToolEnabled(name, toolset.specs.find((s) => s.name === name)?.defaultEnabled ?? false)
    ) {
      return { output: `Tool ${name} is switched off in Tuff settings.`, isError: true }
    }

    // Same rule the gateway applies: only a read may be waved through by a
    // remembered approval, and only for the exact call that was shown.
    const rememberKey = `${name}:${createHash('sha256').update(stableStringify(args)).digest('hex')}`
    if (tool.risk === 'read' && this.remembered.has(rememberKey)) {
      return await this.runTool(name, tool, args)
    }

    let decision: { approved: boolean; remember: boolean }
    try {
      decision = await toolGatewayModule.requestConfirmation(
        {
          tool: name,
          risk: tool.risk,
          summary: tool.summarize(args),
          // The card shows this verbatim, so it is the same pretty-printed JSON
          // the local agent's calls put there — one card format, two callers.
          input: JSON.stringify(args, null, 2)
        },
        signal
      )
    } catch (error) {
      // Fail closed: a gate that cannot ask is not an approval.
      return {
        output: `The user could not be asked to approve ${name}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        isError: true
      }
    }

    if (!decision.approved) {
      return {
        output: `The user denied ${name}. They may allow it if you ask again.`,
        isError: true
      }
    }
    // The card offers "remember for this session" to both callers, so it has to
    // mean something here too — dropped silently it is a promise the UI makes
    // and the code does not keep.
    if (decision.remember && tool.risk === 'read') this.remembered.add(rememberKey)

    return await this.runTool(name, tool, args)
  }

  /** Runs the tool and reduces both success and failure to a wire-safe outcome. */
  private async runTool(
    name: string,
    tool: { execute: (args: Record<string, unknown>) => Promise<ToolResult> },
    args: Record<string, unknown>
  ): Promise<McpCallOutcome> {
    try {
      const result = await tool.execute(args)
      return { output: truncateForModel(result.output), isError: result.isError }
    } catch {
      return { output: `${name} failed to run.`, isError: true }
    }
  }

  private async stopListener(): Promise<void> {
    const starting = this.starting
    if (starting) {
      try {
        await starting
      } catch {
        // A failed start has no listener to close.
      }
    }

    const pendingStop = this.stopping
    if (pendingStop) await pendingStop

    const handle = this.handle
    this.handle = null
    if (!handle) return

    const closing = handle.close()
    this.stopping = closing
    try {
      await closing
    } finally {
      if (this.stopping === closing) this.stopping = null
    }
  }

  private buildServerOptions(port: number): McpHostServerOptions {
    return {
      port,
      token: this.token,
      isExternalAuthEnabled: () => this.isEnabled(),
      getExternalToken: () => this.token,
      verifySessionToken: (presented) => this.sessionTokens.verifyDetailed(presented),
      serverVersion: MCP_HOST_SERVER_VERSION,
      instructions: (auth) => this.getInstructions(auth),
      listTools: (auth) => this.listExposedTools(auth),
      canCallTool: (name, auth) => this.canCallExposedTool(name, auth),
      callTool: (name, args, signal, auth) => this.callTool(name, args, signal, auth),
      listResources: (auth) => this.listExposedResources(auth),
      readResource: (uri, signal, auth) => this.readExposedResource(uri, signal, auth),
      onLog: (message) => mcpHostLog.info(message)
    }
  }

  private async maybeStopIdleInternalListener(): Promise<void> {
    if (this.isEnabled() || this.sessionTokens.hasRegisteredTokens()) return
    if (this.starting) {
      try {
        await this.starting
      } catch {
        return
      }
    }
    if (this.isEnabled() || this.sessionTokens.hasRegisteredTokens()) return
    if (!this.handle) return
    await this.stopListener()
  }

  private async startListener(
    mode: 'external' | 'internal' = 'external'
  ): Promise<McpHostServerHandle | null> {
    while (this.stopping) await this.stopping
    if (this.starting) {
      if (mode === 'external') {
        try {
          const existing = await this.starting
          if (!existing) return null
          if (existing.port === resolveMcpHostPort(this.settings.port)) return existing
        } catch {
          // Concurrent internal start failed; proceed to attempt external bind.
        }
      } else {
        const existing = await this.starting
        if (existing) return existing
      }
    }
    if (this.handle) {
      if (mode === 'internal') return this.handle
      const desiredPort = resolveMcpHostPort(this.settings.port)
      if (this.handle.port === desiredPort) {
        this.lastError = undefined
        return this.handle
      }
      await this.stopListener()
      while (this.stopping) await this.stopping
      if (this.starting) return await this.starting
      if (this.handle) return this.handle
    }

    if (mode === 'internal') {
      this.starting = (async (): Promise<McpHostServerHandle | null> => {
        try {
          const preferredPort =
            this.internalPortOverride !== undefined
              ? this.internalPortOverride
              : resolveMcpHostPort(this.settings.port)
          let handle: McpHostServerHandle
          try {
            handle = await startMcpHostServer(this.buildServerOptions(preferredPort))
          } catch (error) {
            if (preferredPort !== 0 && isAddrInUseError(error)) {
              handle = await startMcpHostServer(this.buildServerOptions(0))
            } else {
              throw error
            }
          }
          this.handle = handle
          return handle
        } catch (error) {
          mcpHostLog.warn('Internal orchestration MCP listener failed to start', {
            error: error instanceof Error ? error.message : String(error)
          })
          throw error
        } finally {
          this.starting = null
        }
      })()
      return await this.starting
    }

    this.starting = (async (): Promise<McpHostServerHandle | null> => {
      try {
        const handle = await startMcpHostServer(
          this.buildServerOptions(resolveMcpHostPort(this.settings.port))
        )
        this.handle = handle
        this.lastError = undefined
        return handle
      } catch (error) {
        // A code the page words for a port it cannot have; anything else is the system's text.
        this.lastError = mcpHostListenFailure(error)
        mcpHostLog.warn('MCP host listener failed to start', {
          error: error instanceof Error ? error.message : String(error)
        })
        this.settings = { ...this.settings, enabled: false }
        // Awaited, because a save that does not land leaves `enabled: true` on
        // disk and the next launch retries the bind that just failed.
        if (!(await this.persist())) {
          this.lastError = mcpHostUnsavedStartFailure(this.lastError)
        }
        return null
      } finally {
        this.starting = null
      }
    })()

    return await this.starting
  }

  /**
   * Reads the persisted settings, once.
   *
   * `onInit` runs before the storage module is ready — reading there throws
   * `StorageModule not ready: pending` and silently falls back to defaults,
   * which would both forget the user's token and let the next write persist
   * those defaults over the real file. So the read waits for readiness instead,
   * and is remembered only once it succeeds.
   */
  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    if (this.loading) return await this.loading
    this.loading = (async () => {
      try {
        await waitForMainStorageReady()
        this.settings = normalizeMcpHostSettings(getMainConfig(StorageList.MCP_HOST_SETTINGS))
        // Absent is not an error here: a fresh install has no token until the
        // user enables the server, which is what minting one is for.
        this.token =
          (await getSecureStoreValue(
            this.secureStoreRoot(),
            MCP_HOST_TOKEN_REF,
            MCP_HOST_TOKEN_PURPOSE
          )) ?? ''
        this.loaded = true
      } catch (error) {
        mcpHostLog.warn('Failed to load MCP host settings, using defaults', {
          error: error instanceof Error ? error.message : String(error)
        })
      } finally {
        this.loading = null
      }
    })()
    return await this.loading
  }

  private secureStoreRoot(): string {
    return resolveRuntimeRootPath(app)
  }

  /**
   * Mints the token on first use and gives it somewhere safe to live. Refuses
   * rather than falling back to the settings file: a credential written to plain
   * JSON is exactly what the repository forbids.
   */
  private async ensureToken(): Promise<void> {
    const root = this.secureStoreRoot()
    if (!isSecureStoreAvailable(root)) {
      throw new Error(
        `${McpHostFailureCode.SecureStoreUnavailable}: the access token cannot be stored`
      )
    }
    this.token = mintMcpHostToken()
    const stored = await setSecureStoreValue(
      root,
      MCP_HOST_TOKEN_REF,
      this.token,
      MCP_HOST_TOKEN_PURPOSE
    )
    if (!stored) {
      this.token = ''
      throw new Error(
        `${McpHostFailureCode.TokenNotStored}: failed to store the access token in secure storage`
      )
    }
  }

  /**
   * Durable, not fire-and-forget — and *checked*. `saveMainConfigDurable`
   * resolves `{ success: false }` (rolling the cache back to the previous value)
   * when the write cannot land, so a caller that ignores it goes on to start a
   * listener for settings that will not survive the restart: the client config
   * the user pasted elsewhere then points at a port that only answers until the
   * app closes.
   */
  private async persist(): Promise<boolean> {
    try {
      await waitForMainStorageReady()
      const result = await saveMainConfigDurable(StorageList.MCP_HOST_SETTINGS, this.settings)
      if (!result?.success) {
        mcpHostLog.warn('MCP host settings were not persisted')
        return false
      }
      this.loaded = true
      return true
    } catch (error) {
      mcpHostLog.warn('Failed to persist MCP host settings', {
        error: error instanceof Error ? error.message : String(error)
      })
      return false
    }
  }

  private getState(): McpHostState {
    const toolset = this.ensureToolset()
    const tools: McpHostToolView[] = toolset.specs.map((spec) => ({
      name: spec.name,
      description: spec.description,
      risk: spec.risk,
      enabled: this.isToolEnabled(spec.name, spec.defaultEnabled)
    }))
    const externalRunning = this.isEnabled() && this.handle !== null
    return {
      enabled: this.isEnabled(),
      running: externalRunning,
      endpoint: externalRunning ? (this.handle?.url ?? null) : null,
      port: externalRunning
        ? (this.handle?.port ?? resolveMcpHostPort(this.settings.port))
        : resolveMcpHostPort(this.settings.port),
      token: this.token,
      tools,
      lastError: this.lastError
    }
  }

  /**
   * Host-only read of the live loopback MCP endpoint when the user has enabled
   * the server and it is already listening. Never starts the listener ("off means off").
   */
  getActiveServerConfig(): { url: string; token: string } | null {
    if (!this.isEnabled() || !this.handle || !this.token) return null
    return { url: this.handle.url, token: this.token }
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    const runtime = resolveMainRuntime(ctx, 'McpHostModule.onInit')
    const transport = runtime.transport as unknown as {
      on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
    }

    this.disposers.push(
      transport.on(McpHostEvents.getState, (async (_payload: void, context: HandlerContext) => {
        assertHostOwnedMcpHost(context)
        await this.ensureLoaded()
        return this.getState()
      }) as never),

      transport.on(McpHostEvents.setEnabled, (async (
        payload: { enabled: boolean },
        context: HandlerContext
      ) => {
        assertHostOwnedMcpHost(context)
        await this.ensureLoaded()
        const previous = { ...this.settings }
        if (payload.enabled === true) {
          // A token is minted on first use, not at install time: an unused
          // feature should not leave a credential anywhere.
          if (!this.token) await this.ensureToken()
          this.settings.enabled = true
          if (!(await this.persist())) {
            this.settings = previous
            throw new Error(
              `${McpHostFailureCode.SettingsNotSaved}: the switch was not saved, so the server was left off`
            )
          }
          await this.startListener()
        } else {
          this.settings.enabled = false
          if (!(await this.persist())) {
            this.settings = previous
            throw new Error(
              `${McpHostFailureCode.SettingsNotSaved}: the switch was not saved, so the server was left on`
            )
          }
          this.remembered.clear()
          if (!this.sessionTokens.hasRegisteredTokens()) {
            await this.stopListener()
          }
        }
        return this.getState()
      }) as never),

      transport.on(McpHostEvents.setToolEnabled, (async (
        payload: { name: string; enabled: boolean },
        context: HandlerContext
      ) => {
        assertHostOwnedMcpHost(context)
        await this.ensureLoaded()
        const toolset = this.ensureToolset()
        if (!toolset.specs.some((spec) => spec.name === payload.name)) {
          throw new Error(`${McpHostFailureCode.UnknownTool}: ${payload.name}`)
        }
        const previous = { ...this.settings }
        this.settings.tools = { ...this.settings.tools, [payload.name]: payload.enabled === true }
        if (!(await this.persist())) {
          this.settings = previous
          throw new Error(
            `${McpHostFailureCode.SettingsNotSaved}: the switch for ${payload.name} was not saved`
          )
        }
        if (payload.enabled !== true) {
          const prefix = `${payload.name}:`
          for (const key of this.remembered) {
            if (key === payload.name || key.startsWith(prefix)) this.remembered.delete(key)
          }
        }
        return this.getState()
      }) as never),

      transport.on(McpHostEvents.setPort, (async (
        payload: { port: number },
        context: HandlerContext
      ) => {
        assertHostOwnedMcpHost(context)
        await this.ensureLoaded()
        const port = resolveMcpHostPort(payload.port)
        if (port === this.settings.port) return this.getState()
        // A running listener holds the old port; rebinding is the only way the
        // new one takes effect, and doing it here keeps the state truthful.
        await this.stopListener()
        const previous = { ...this.settings }
        this.settings.port = port
        if (!(await this.persist())) {
          this.settings = previous
          if (this.isEnabled()) await this.startListener('external')
          else if (this.sessionTokens.hasRegisteredTokens()) await this.startListener('internal')
          throw new Error(
            `${McpHostFailureCode.SettingsNotSaved}: the port was not saved, so the previous one was kept`
          )
        }
        this.remembered.clear()
        if (this.isEnabled()) await this.startListener('external')
        else if (this.sessionTokens.hasRegisteredTokens()) await this.startListener('internal')
        return this.getState()
      }) as never),

      transport.on(McpHostEvents.rotateToken, (async (
        _payload: undefined,
        context: HandlerContext
      ) => {
        assertHostOwnedMcpHost(context)
        await this.ensureLoaded()
        const previous = this.token
        try {
          await this.ensureToken()
        } catch (error) {
          this.token = previous
          throw error
        }
        this.remembered.clear()
        // The old token is worthless the moment the store changes, but the
        // listener compares against the value it started with, so it restarts.
        await this.restartForToken()
        return this.getState()
      }) as never)
    )

    mcpHostLog.info('MCP host channels registered')

    // A listener the user switched on comes back with the app: the client config
    // they pasted elsewhere is still pointing at this port, and an endpoint that
    // only answers after a manual toggle is a broken config, not a safe default.
    // Driven by readiness rather than ordered after it, because `onInit` runs
    // while storage is still pending. No token means no listener: an endpoint
    // that rejects every caller is not a working server, and minting one here
    // would hand out a credential the user never asked for.
    void this.ensureLoaded().then(() => {
      if (!this.isEnabled()) return null
      if (!this.token) {
        mcpHostLog.warn('MCP host is enabled but has no stored token; leaving the listener down')
        return null
      }
      return this.startListener()
    })
  }

  private async restartForToken(): Promise<void> {
    if (!this.isEnabled()) return
    if (this.sessionTokens.hasRegisteredTokens()) {
      // External token is evaluated dynamically via `getExternalToken()`, so
      // registered internal orchestration sessions (active or suspended-pooled) stay uninterrupted.
      return
    }
    await this.stopListener()
    await this.startListener('external')
  }

  async onDestroy(): Promise<void> {
    this.sessionTokens.revokeAll()
    this.orchestrationDispatcher = null
    this.remembered.clear()
    for (const dispose of this.disposers) dispose()
    this.disposers = []
    try {
      await this.starting
    } catch {
      // A failed start has nothing to close; teardown still resets state.
    }
    await this.stopListener()
  }
}

function assertHostOwnedMcpHost(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(`[McpHost] Plugin '${pluginId}' cannot drive the local MCP server`)
  }
}

export function mintMcpHostToken(): string {
  return randomBytes(32).toString('hex')
}

/** Secure-store key and purpose for the bearer token; never written to JSON. */
export const MCP_HOST_TOKEN_REF = 'mcp.host.token'
export const MCP_HOST_TOKEN_PURPOSE = 'mcp-host-token'

export const MCP_HOST_SERVER_VERSION = '1.0.0'

export const mcpHostModule = new McpHostModule()
