/**
 * Tuff as a local-first A2A (Agent2Agent) host.
 *
 * Mirrors `McpHostModule` security and lifecycle discipline:
 * - **Off by default**: fresh installs bind no socket and mint no credential.
 * - **Loopback only**: binds `127.0.0.1` with constant-time Bearer verification.
 * - **Zero plaintext token storage**: bearer token lives exclusively in
 *   `secure-store.ts` (`local-secret`, complying with PRD-QUALITY-BASELINE §4.3:
 *   zero OS Keychain / `safeStorage` usage).
 * - **Shared confirmation gate**: every task flows through
 *   `toolGatewayModule.requestConfirmation` (never silently auto-approved).
 */

import { randomBytes } from 'node:crypto'
import type { MaybePromise, ModuleInitContext } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type {
  A2aHostSkillView,
  A2aHostState
} from '@talex-touch/utils/transport/sdk/domains/a2a-host'
import { A2aHostEvents } from '@talex-touch/utils/transport/sdk/domains/a2a-host'
import type {
  A2AAgentCard,
  A2AServerHandle,
  A2AServerOptions
} from '@talex-touch/tuff-intelligence'
import { A2A_DEFAULT_BIND_ADDRESS, startA2AServer } from '@talex-touch/tuff-intelligence'
import { app } from 'electron'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { resolveRuntimeRootPath } from '../../utils/app-root-path'
import { createLogger } from '../../utils/logger'
import {
  getSecureStoreValue,
  isSecureStoreAvailable,
  setSecureStoreValue
} from '../../utils/secure-store'
import { BaseModule } from '../abstract-base-module'
import { aiOrchestratorStore } from '../ai/ai-orchestrator-store'
import { listEnabledLocalSkills, type LocalSkillEntry } from '../ai/skill-local-sources'
import { mcpHostModule } from '../mcp-host'
import { useMainStorage, waitForMainStorageReady } from '../storage'
import { toolGatewayModule } from '../tool-gateway'
import type { ConfirmationDecision, ConfirmationRequest } from '../tool-gateway/gateway-server'
import { truncateForModel, type ToolDefinition } from '../tool-gateway/tool-registry'
import {
  A2A_HOST_SKILL_SPECS,
  buildTuffA2AAgentCard,
  findA2AHostSkillSpec,
  type A2AHostSkillSpec
} from './a2a-host-card'
import { createA2AHostExecutor } from './a2a-host-executor'
import {
  A2A_HOST_SERVER_VERSION,
  A2A_HOST_STORAGE_KEY,
  A2A_HOST_TOKEN_PURPOSE,
  A2A_HOST_TOKEN_REF,
  A2AHostFailureCode,
  DEFAULT_A2A_HOST_SETTINGS,
  formatA2AHostListenFailure,
  formatA2AHostUnsavedStartFailure,
  normalizeA2AHostSettings,
  resolveA2AHostPort,
  type A2AHostSettings
} from './a2a-host-settings'

export * from './a2a-host-card'
export * from './a2a-host-executor'
export * from './a2a-host-settings'

const a2aHostLog = createLogger('a2a-host')

export type A2AHostSkillView = A2aHostSkillView
export type A2AHostState = A2aHostState

export interface A2AHostTransport {
  on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
}

export interface A2AHostImportedSkill {
  id: string
  name: string
  description: string
}

export interface A2AHostModuleDeps {
  resolveRootPath?: () => string
  secureStore?: {
    isAvailable: (rootPath: string) => boolean
    getValue: (rootPath: string, key: string, purpose: string) => Promise<string | null>
    setValue: (
      rootPath: string,
      key: string,
      value: string | null,
      purpose: string
    ) => Promise<boolean>
  }
  storage?: {
    waitForReady: () => Promise<unknown>
    getConfig: (key: string) => unknown
    saveConfigDurable: (key: string, value: unknown) => Promise<{ success: boolean }>
  }
  createToolRegistry?: () => Map<string, ToolDefinition>
  requestConfirmation?: (
    request: Omit<ConfirmationRequest, 'callId'>,
    signal: AbortSignal
  ) => Promise<ConfirmationDecision>
  /** Host-owned secret readiness check (defaults to fail-closed `false`). */
  isSecretAvailable?: (keyName: string) => Promise<boolean> | boolean
  listLocalSkills?: () => Promise<LocalSkillEntry[]>
  listImportedSkills?: () => Promise<A2AHostImportedSkill[]>
  getMcpEndpoint?: () => string | null
  startServer?: (options: A2AServerOptions) => Promise<A2AServerHandle>
  /** Optional port override for sealed tests (e.g. `0` for ephemeral loopback port). */
  listenPortOverride?: number
  /** Optional transport override for sealed tests verifying host-only event handlers. */
  transport?: A2AHostTransport
}

export function assertHostOwned(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(`[A2AHost] Plugin '${pluginId}' cannot drive the local A2A host`)
  }
}

export function mintA2AHostToken(): string {
  return randomBytes(32).toString('hex')
}

export class A2AHostModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('A2AHost')

  private disposers: Array<() => void> = []
  private handle: A2AServerHandle | null = null
  private starting: Promise<A2AServerHandle | null> | null = null
  private stopping: Promise<void> | null = null
  private settings: A2AHostSettings = { ...DEFAULT_A2A_HOST_SETTINGS, skills: {} }
  private loaded = false
  private loading: Promise<void> | null = null
  private token = ''
  private lastError: string | undefined
  private readonly rememberedReadApprovals = new Set<string>()
  private readonly deps: Required<Omit<A2AHostModuleDeps, 'listenPortOverride' | 'transport'>> & {
    listenPortOverride?: number
    transport?: A2AHostTransport
  }

  constructor(deps: A2AHostModuleDeps = {}) {
    super(A2AHostModule.key, { create: false })
    this.deps = {
      resolveRootPath: deps.resolveRootPath ?? (() => resolveRuntimeRootPath(app)),
      secureStore: deps.secureStore ?? {
        isAvailable: (rootPath) => isSecureStoreAvailable(rootPath),
        getValue: (rootPath, key, purpose) => getSecureStoreValue(rootPath, key, purpose),
        setValue: (rootPath, key, value, purpose) =>
          setSecureStoreValue(rootPath, key, value, purpose)
      },
      storage: deps.storage ?? {
        waitForReady: () => waitForMainStorageReady(),
        getConfig: (key) => useMainStorage().getConfig(key),
        saveConfigDurable: (key, value) =>
          useMainStorage().saveConfigDurable(key, value, { force: true })
      },
      createToolRegistry: deps.createToolRegistry ?? (() => toolGatewayModule.createRegistry()),
      requestConfirmation:
        deps.requestConfirmation ??
        ((request, signal) => toolGatewayModule.requestConfirmation(request, signal)),
      isSecretAvailable: deps.isSecretAvailable ?? (() => false),
      listLocalSkills: deps.listLocalSkills ?? (() => listEnabledLocalSkills()),
      listImportedSkills:
        deps.listImportedSkills ??
        (async () => {
          const items = await aiOrchestratorStore.listImportedItems()
          return items
            .filter((item) => Boolean(item.contentRef) && item.active === true)
            .map((item) => ({
              id: item.id,
              name: item.name || item.id,
              description: item.alias ?? ''
            }))
        }),
      getMcpEndpoint:
        deps.getMcpEndpoint ?? (() => mcpHostModule.getActiveServerConfig()?.url ?? null),
      startServer: deps.startServer ?? ((options) => startA2AServer(options)),
      listenPortOverride: deps.listenPortOverride,
      transport: deps.transport
    }
  }

  private buildSkillsCatalogTool(): ToolDefinition {
    return {
      name: 'tuff_a2a_skills_catalog',
      risk: 'read',
      summarize: () => 'List active SKILL.md entries in Tuff',
      execute: async () => {
        const lines = ['id\tsource\tname\tdescription']
        try {
          for (const skill of await this.deps.listLocalSkills()) {
            lines.push([skill.id, 'linked', skill.name, skill.description.trim()].join('\t'))
          }
        } catch {
          lines.push(['', 'linked', '', 'unavailable'].join('\t'))
        }
        try {
          for (const skill of await this.deps.listImportedSkills()) {
            lines.push([skill.id, 'imported', skill.name, skill.description.trim()].join('\t'))
          }
        } catch {
          lines.push(['', 'imported', '', 'unavailable'].join('\t'))
        }
        if (lines.length === 1) {
          return {
            output: 'No active SKILL.md skills are enabled in Tuff.',
            isError: false
          }
        }
        return {
          output: truncateForModel(lines.join('\n')),
          isError: false
        }
      }
    }
  }

  private resolveToolForSpec(spec: A2AHostSkillSpec): ToolDefinition | null {
    if (spec.hostOwned && spec.id === 'tuff.skills.catalog') {
      return this.buildSkillsCatalogTool()
    }
    if (!spec.toolName) return null
    const registry = this.deps.createToolRegistry()
    return registry.get(spec.toolName) ?? null
  }

  private isSkillEnabled(spec: A2AHostSkillSpec): boolean {
    const override = this.settings.skills[spec.id]
    return typeof override === 'boolean' ? override : spec.defaultEnabled
  }

  private listBackedSpecs(): A2AHostSkillSpec[] {
    const registry = this.deps.createToolRegistry()
    return A2A_HOST_SKILL_SPECS.filter((spec) =>
      spec.hostOwned ? true : Boolean(spec.toolName && registry.has(spec.toolName))
    )
  }

  private listExposedSpecs(): A2AHostSkillSpec[] {
    return this.listBackedSpecs().filter((spec) => this.isSkillEnabled(spec))
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    if (this.loading) return await this.loading

    this.loading = (async () => {
      try {
        await this.deps.storage.waitForReady()
        this.settings = normalizeA2AHostSettings(this.deps.storage.getConfig(A2A_HOST_STORAGE_KEY))
        const root = this.deps.resolveRootPath()
        this.token =
          (await this.deps.secureStore.getValue(
            root,
            A2A_HOST_TOKEN_REF,
            A2A_HOST_TOKEN_PURPOSE
          )) ?? ''
        this.loaded = true
      } catch (error) {
        a2aHostLog.warn('Failed to load A2A host settings, staying off', {
          error: error instanceof Error ? error.message : String(error)
        })
      } finally {
        this.loading = null
      }
    })()

    return await this.loading
  }

  private async ensureToken(): Promise<void> {
    const root = this.deps.resolveRootPath()
    if (!this.deps.secureStore.isAvailable(root)) {
      throw new Error(
        `${A2AHostFailureCode.SecureStoreUnavailable}: local encrypted secure store is unavailable`
      )
    }
    const candidate = mintA2AHostToken()
    const stored = await this.deps.secureStore.setValue(
      root,
      A2A_HOST_TOKEN_REF,
      candidate,
      A2A_HOST_TOKEN_PURPOSE
    )
    if (!stored) {
      throw new Error(
        `${A2AHostFailureCode.TokenNotStored}: failed to persist A2A bearer token in secure store`
      )
    }
    this.token = candidate
  }

  private async persist(): Promise<boolean> {
    try {
      await this.deps.storage.waitForReady()
      const result = await this.deps.storage.saveConfigDurable(A2A_HOST_STORAGE_KEY, this.settings)
      if (!result?.success) {
        a2aHostLog.warn('A2A host settings were not persisted')
        return false
      }
      this.loaded = true
      return true
    } catch (error) {
      a2aHostLog.warn('Failed to persist A2A host settings', {
        error: error instanceof Error ? error.message : String(error)
      })
      return false
    }
  }

  private async stopListener(): Promise<void> {
    const starting = this.starting
    if (starting) {
      try {
        await starting
      } catch {
        // Failed start has no listener to close.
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

  private async startListener(): Promise<A2AServerHandle | null> {
    while (this.stopping) await this.stopping
    if (this.starting) return await this.starting
    if (this.handle) return this.handle

    const executor = createA2AHostExecutor({
      resolveSkillSpec: (skillId) => findA2AHostSkillSpec(skillId),
      isSkillEnabled: (spec) => this.isSkillEnabled(spec),
      resolveTool: (spec) => this.resolveToolForSpec(spec),
      requestConfirmation: (request, signal) => this.deps.requestConfirmation(request, signal),
      isSecretAvailable: (keyName) => this.deps.isSecretAvailable(keyName),
      rememberedReadApprovals: this.rememberedReadApprovals,
      onLog: (message) => a2aHostLog.info(message)
    })

    const port =
      this.deps.listenPortOverride !== undefined
        ? this.deps.listenPortOverride
        : resolveA2AHostPort(this.settings.port)

    this.starting = (async (): Promise<A2AServerHandle | null> => {
      try {
        const handle = await this.deps.startServer({
          host: A2A_DEFAULT_BIND_ADDRESS,
          port,
          token: this.token,
          agentCard: ({ url }) =>
            buildTuffA2AAgentCard({
              url,
              skills: this.listExposedSpecs(),
              mcpEndpoint: this.deps.getMcpEndpoint(),
              version: A2A_HOST_SERVER_VERSION
            }),
          executor,
          onLog: (message) => a2aHostLog.info(message)
        })
        this.handle = handle
        this.lastError = undefined
        return handle
      } catch (error) {
        this.lastError = formatA2AHostListenFailure(error)
        a2aHostLog.warn('A2A host listener failed to start', {
          error: error instanceof Error ? error.message : String(error)
        })
        this.settings = { ...this.settings, enabled: false }
        if (!(await this.persist())) {
          this.lastError = formatA2AHostUnsavedStartFailure(this.lastError)
        }
        return null
      } finally {
        this.starting = null
      }
    })()

    return await this.starting
  }

  getState(): A2AHostState {
    const backed = this.listBackedSpecs()
    return {
      enabled: this.settings.enabled === true,
      running: this.handle !== null,
      endpoint: this.handle?.url ?? null,
      agentCardUrl: this.handle?.agentCardUrl ?? null,
      port: this.handle?.port ?? resolveA2AHostPort(this.settings.port),
      token: this.token,
      tokenConfigured: Boolean(this.token),
      skills: backed.map((spec) => ({
        id: spec.id,
        name: spec.name,
        description: spec.description,
        risk: spec.risk,
        enabled: this.isSkillEnabled(spec)
      })),
      ...(this.lastError ? { lastError: this.lastError } : {})
    }
  }

  /**
   * Host-only read of the live loopback A2A endpoint when enabled and listening.
   * Never starts the listener ("off means off").
   */
  getActiveServerConfig(): { url: string; agentCardUrl: string; token: string } | null {
    if (this.settings.enabled !== true || !this.handle || !this.token) return null
    return {
      url: this.handle.url,
      agentCardUrl: this.handle.agentCardUrl,
      token: this.token
    }
  }

  /** Returns a fresh Agent Card snapshot for diagnostics or live discovery checks. */
  getAgentCardSnapshot(): A2AAgentCard {
    const port = this.handle?.port ?? resolveA2AHostPort(this.settings.port)
    const url = this.handle?.url ?? `http://${A2A_DEFAULT_BIND_ADDRESS}:${port}/a2a`
    return buildTuffA2AAgentCard({
      url,
      skills: this.listExposedSpecs(),
      mcpEndpoint: this.deps.getMcpEndpoint(),
      version: A2A_HOST_SERVER_VERSION
    })
  }

  async setEnabled(enabled: boolean): Promise<A2AHostState> {
    await this.ensureLoaded()
    const previous: A2AHostSettings = {
      ...this.settings,
      skills: { ...this.settings.skills }
    }

    if (enabled) {
      if (!this.token) await this.ensureToken()
      this.settings.enabled = true
      if (!(await this.persist())) {
        this.settings = previous
        throw new Error(
          `${A2AHostFailureCode.SettingsNotSaved}: A2A host switch was not saved, leaving listener off`
        )
      }
      await this.startListener()
    } else {
      this.settings.enabled = false
      if (!(await this.persist())) {
        this.settings = previous
        throw new Error(
          `${A2AHostFailureCode.SettingsNotSaved}: A2A host switch was not saved, leaving listener on`
        )
      }
      this.lastError = undefined
      this.rememberedReadApprovals.clear()
      await this.stopListener()
    }

    return this.getState()
  }

  async setSkillEnabled(skillId: string, enabled: boolean): Promise<A2AHostState> {
    await this.ensureLoaded()
    if (!findA2AHostSkillSpec(skillId)) {
      throw new Error(`${A2AHostFailureCode.UnknownSkill}: ${skillId}`)
    }
    const previous: A2AHostSettings = {
      ...this.settings,
      skills: { ...this.settings.skills }
    }
    this.settings.skills = { ...this.settings.skills, [skillId]: enabled === true }
    if (!(await this.persist())) {
      this.settings = previous
      throw new Error(
        `${A2AHostFailureCode.SettingsNotSaved}: skill switch for ${skillId} was not saved`
      )
    }
    if (!enabled) {
      const prefix = `${skillId}:`
      for (const key of this.rememberedReadApprovals) {
        if (key === skillId || key.startsWith(prefix)) {
          this.rememberedReadApprovals.delete(key)
        }
      }
    }
    return this.getState()
  }

  async setPort(port: number): Promise<A2AHostState> {
    await this.ensureLoaded()
    const resolved = resolveA2AHostPort(port)
    if (resolved === this.settings.port) return this.getState()

    await this.stopListener()
    const previous: A2AHostSettings = {
      ...this.settings,
      skills: { ...this.settings.skills }
    }
    this.settings.port = resolved
    if (!(await this.persist())) {
      this.settings = previous
      if (this.settings.enabled) await this.startListener()
      throw new Error(
        `${A2AHostFailureCode.SettingsNotSaved}: A2A host port was not saved, keeping previous port`
      )
    }
    this.lastError = undefined
    this.rememberedReadApprovals.clear()
    if (this.settings.enabled) await this.startListener()
    return this.getState()
  }

  async rotateToken(): Promise<A2AHostState> {
    await this.ensureLoaded()
    const previousToken = this.token
    try {
      await this.ensureToken()
    } catch (error) {
      this.token = previousToken
      throw error
    }
    this.rememberedReadApprovals.clear()
    if (this.settings.enabled) {
      await this.stopListener()
      await this.startListener()
    }
    return this.getState()
  }

  private resolveTransport(ctx: ModuleInitContext<TalexEvents>): A2AHostTransport | null {
    if (this.deps.transport) return this.deps.transport
    if (!ctx || (!ctx.runtime && !ctx.app)) return null
    const runtime = resolveMainRuntime(ctx, 'A2AHostModule.onInit')
    return runtime.transport as unknown as A2AHostTransport
  }

  private registerTransportHandlers(ctx: ModuleInitContext<TalexEvents>): void {
    for (const dispose of this.disposers) dispose()
    this.disposers = []

    const transport = this.resolveTransport(ctx)
    if (!transport) return

    this.disposers.push(
      transport.on(A2aHostEvents.getState, (async (_payload: void, context: HandlerContext) => {
        assertHostOwned(context)
        await this.ensureLoaded()
        return this.getState()
      }) as never),

      transport.on(A2aHostEvents.setEnabled, (async (
        payload: { enabled: boolean },
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.setEnabled(payload?.enabled === true)
      }) as never),

      transport.on(A2aHostEvents.setSkillEnabled, (async (
        payload: { skillId: string; enabled: boolean },
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.setSkillEnabled(String(payload?.skillId ?? ''), payload?.enabled === true)
      }) as never),

      transport.on(A2aHostEvents.setPort, (async (
        payload: { port: number },
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.setPort(payload?.port)
      }) as never),

      transport.on(A2aHostEvents.rotateToken, (async (_payload: void, context: HandlerContext) => {
        assertHostOwned(context)
        return await this.rotateToken()
      }) as never)
    )

    a2aHostLog.info('A2A host channels registered')
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    this.registerTransportHandlers(ctx)

    // Non-blocking startup: wait for storage readiness asynchronously, and
    // never bind a listener or mint a token unless explicitly enabled by user.
    void this.ensureLoaded().then(() => {
      if (this.settings.enabled !== true) return null
      if (!this.token) {
        a2aHostLog.warn('A2A host is enabled but has no stored token; leaving listener down')
        return null
      }
      return this.startListener()
    })
  }

  async onDestroy(): Promise<void> {
    this.rememberedReadApprovals.clear()
    for (const dispose of this.disposers) dispose()
    this.disposers = []
    try {
      await this.starting
    } catch {
      // Failed start leaves nothing to close.
    }
    await this.stopListener()
  }
}

export const a2aHostModule = new A2AHostModule()
