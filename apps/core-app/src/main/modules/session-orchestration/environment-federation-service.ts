import type { MainDatabase } from '../../db/db-write'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  A2AClient,
  A2AHttpError,
  A2A_DEFAULT_BIND_ADDRESS,
  A2A_PROTOCOL_VERSION,
  assertValidA2AUrl,
  startA2AServer,
  type A2AAgentCard,
  type A2AMessage,
  type A2AServerHandle
} from '@talex-touch/tuff-intelligence'
import {
  comparePermissionLevel,
  ORCHESTRATION_ENVIRONMENT_ACCESS_LEVELS,
  SessionOrchestrationErrorCode,
  type OrchestrationEnvironmentAccess,
  type OrchestrationEnvironmentLinkRequest,
  type OrchestrationEnvironmentLinkResult,
  type OrchestrationEnvironmentLinksRequest,
  type OrchestrationEnvironmentLinksResult,
  type OrchestrationEnvironmentPreferences,
  type OrchestrationEnvironmentPreferencesUpdateRequest,
  type OrchestrationEnvironmentReadRequest,
  type OrchestrationEnvironmentRecord,
  type OrchestrationEnvironmentStatus,
  type OrchestrationEnvironmentUnlinkRequest,
  type OrchestrationEnvironmentUnlinkResult,
  type SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import { asc, eq } from 'drizzle-orm'
import { orchestrationEnvironments } from '../../db/schema'
import {
  getSecureStoreValue,
  isSecureStoreAvailable,
  setSecureStoreValue
} from '../../utils/secure-store'
import {
  SessionOrchestrationError,
  systemOrchestrationClock,
  type OrchestrationCallerContext,
  type OrchestrationClock
} from './errors'

export const REMOTE_ORCHESTRATION_A2A_SKILLS = [
  'tuff.orchestration.capabilities',
  'tuff.orchestration.delegate',
  'tuff.orchestration.send',
  'tuff.orchestration.read',
  'tuff.orchestration.cancel'
] as const

export type RemoteOrchestrationSkillId = (typeof REMOTE_ORCHESTRATION_A2A_SKILLS)[number]

const ENV_TOKEN_PURPOSE = 'orchestration-env-token'
const DEFAULT_PROBE_TIMEOUT_MS = 3_000
const LOCAL_ENV_ID = 'local'

export interface EnvironmentSecureStoreAdapter {
  isAvailable: () => boolean
  getValue: (key: string, purpose: string) => Promise<string | null>
  setValue: (key: string, value: string | null, purpose: string) => Promise<boolean>
}

export interface EnvironmentPairingCard {
  pairingCardId: string
  environmentId: string
  label: string
  url: string
  hint?: string
  requestedAccess: OrchestrationEnvironmentAccess
  createdAt: number
}

export interface EnvironmentFederationServiceOptions {
  getDb: () => MainDatabase | null
  scheduleWrite?: <T>(label: string, op: () => Promise<T>) => Promise<T>
  secureStore?: EnvironmentSecureStoreAdapter
  resolveSecureStoreRootPath?: () => string
  clock?: OrchestrationClock
  probeTimeoutMs?: number
  onPairingCardRequested?: (card: EnvironmentPairingCard) => void
  onRevokeRemoteNode?: (params: {
    environmentId: string
    endpointUrl: string
    token: string | null
  }) => Promise<number>
}

function parsePreferences(raw: string | null | undefined): OrchestrationEnvironmentPreferences {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const rec = parsed as Record<string, unknown>
    return {
      ...(typeof rec.defaultStartFromOrigin === 'boolean'
        ? { defaultStartFromOrigin: rec.defaultStartFromOrigin }
        : {}),
      ...(rec.defaultThreadEnvMode === 'local' || rec.defaultThreadEnvMode === 'worktree'
        ? { defaultThreadEnvMode: rec.defaultThreadEnvMode }
        : {}),
      ...(typeof rec.maxConcurrentRemoteTasks === 'number' &&
      Number.isFinite(rec.maxConcurrentRemoteTasks) &&
      rec.maxConcurrentRemoteTasks > 0
        ? { maxConcurrentRemoteTasks: Math.min(16, Math.floor(rec.maxConcurrentRemoteTasks)) }
        : {})
    }
  } catch {
    return {}
  }
}

function accessToPermissionLevel(access: OrchestrationEnvironmentAccess): SessionPermissionLevel {
  return access
}

function mapEnvironmentRow(
  row: typeof orchestrationEnvironments.$inferSelect
): OrchestrationEnvironmentRecord {
  return {
    environmentId: row.id,
    label: row.label,
    endpointUrl: row.endpointUrl ?? null,
    accessCeiling: (ORCHESTRATION_ENVIRONMENT_ACCESS_LEVELS as readonly string[]).includes(
      row.accessCeiling
    )
      ? (row.accessCeiling as OrchestrationEnvironmentAccess)
      : 'read-only',
    status: row.status as OrchestrationEnvironmentStatus,
    preferences: parsePreferences(row.preferencesJson),
    isLocal: row.id === LOCAL_ENV_ID,
    lastSeenAt: row.lastSeenAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

function normalizeTokenKeyRef(environmentId: string): string {
  const safe = environmentId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60)
  return `orch_env_${safe}`
}

/**
 * Federated Multi-Environment Execution Registry & A2A Router (L026).
 *
 * Security invariants:
 * - Zero OS Keychain (`safeStorage`); Bearer tokens live exclusively in `local-secret`
 *   encrypted `secure-store.ts` (`AES-256-GCM`) and are NEVER written to SQLite or logs.
 * - `linkEnvironment` opens a Host Pairing Card (`status: 'pending'`) and NEVER accepts
 *   or solicits pairing codes / plaintext tokens in model chat.
 * - Only verified Host UI human callers can call `completeEnvironmentLink`.
 * - Remote offline/timeout fails closed within 3 seconds (`ENVIRONMENT_UNREACHABLE`).
 * - `unlinkEnvironment` terminates active remote sessions, revokes/deletes the encrypted token,
 *   and prevents any further calls (`ENVIRONMENT_UNLINKED`).
 */
export class EnvironmentFederationService {
  private readonly getDb: () => MainDatabase | null
  private readonly scheduleWrite: <T>(label: string, op: () => Promise<T>) => Promise<T>
  private readonly secureStore: EnvironmentSecureStoreAdapter
  private readonly clock: OrchestrationClock
  private readonly probeTimeoutMs: number
  private readonly onPairingCardRequested?: (card: EnvironmentPairingCard) => void
  private readonly onRevokeRemoteNode?: EnvironmentFederationServiceOptions['onRevokeRemoteNode']
  private readonly activeRemoteTasksByEnv = new Map<string, Set<string>>()

  constructor(options: EnvironmentFederationServiceOptions) {
    this.getDb = options.getDb
    this.scheduleWrite = options.scheduleWrite ?? (async (_label, op) => await op())
    this.clock = options.clock ?? systemOrchestrationClock
    this.probeTimeoutMs = Math.max(
      250,
      Math.min(3_000, options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS)
    )
    this.onPairingCardRequested = options.onPairingCardRequested
    this.onRevokeRemoteNode = options.onRevokeRemoteNode

    if (options.secureStore) {
      this.secureStore = options.secureStore
    } else {
      const resolveRoot = options.resolveSecureStoreRootPath ?? (() => process.cwd())
      this.secureStore = {
        isAvailable: () => isSecureStoreAvailable(resolveRoot()),
        getValue: (key, purpose) => getSecureStoreValue(resolveRoot(), key, purpose),
        setValue: (key, value, purpose) => setSecureStoreValue(resolveRoot(), key, value, purpose)
      }
    }
  }

  private requireDb(): MainDatabase {
    const db = this.getDb()
    if (!db) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Database is not initialized for environment federation'
      )
    }
    return db
  }

  private async getLocalEnvironmentRecord(): Promise<OrchestrationEnvironmentRecord> {
    const now = this.clock.now()
    const db = this.getDb()
    if (db) {
      const rows = await db
        .select()
        .from(orchestrationEnvironments)
        .where(eq(orchestrationEnvironments.id, LOCAL_ENV_ID))
        .limit(1)
      if (rows[0]) {
        return {
          ...mapEnvironmentRow(rows[0]),
          isLocal: true,
          status: 'online',
          accessCeiling: 'full'
        }
      }
    }
    return {
      environmentId: LOCAL_ENV_ID,
      label: 'Local Workstation',
      endpointUrl: null,
      accessCeiling: 'full',
      status: 'online',
      preferences: { defaultStartFromOrigin: false, defaultThreadEnvMode: 'local' },
      isLocal: true,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now
    }
  }

  async getDefaultStartFromOrigin(environmentId = LOCAL_ENV_ID): Promise<boolean> {
    const envId = environmentId?.trim() || LOCAL_ENV_ID
    const db = this.getDb()
    if (!db) return false
    const rows = await db
      .select({ preferencesJson: orchestrationEnvironments.preferencesJson })
      .from(orchestrationEnvironments)
      .where(eq(orchestrationEnvironments.id, envId))
      .limit(1)
    if (!rows[0]) return false
    return parsePreferences(rows[0].preferencesJson).defaultStartFromOrigin === true
  }

  async readEnvironment(
    _caller: OrchestrationCallerContext,
    request?: OrchestrationEnvironmentReadRequest
  ): Promise<OrchestrationEnvironmentRecord> {
    const envId = request?.environmentId?.trim() || LOCAL_ENV_ID
    if (envId === LOCAL_ENV_ID) {
      return await this.getLocalEnvironmentRecord()
    }

    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationEnvironments)
      .where(eq(orchestrationEnvironments.id, envId))
      .limit(1)
    if (!rows[0]) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.EnvironmentNotFound,
        `Environment '${envId}' not found`
      )
    }
    return mapEnvironmentRow(rows[0])
  }

  async listEnvironments(
    _caller: OrchestrationCallerContext,
    request?: OrchestrationEnvironmentLinksRequest
  ): Promise<OrchestrationEnvironmentLinksResult> {
    const local = await this.getLocalEnvironmentRecord()
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationEnvironments)
      .orderBy(asc(orchestrationEnvironments.createdAt))

    const remotes = rows
      .filter((row) => row.id !== LOCAL_ENV_ID)
      .map(mapEnvironmentRow)
      .filter((env) => request?.includeUnlinked === true || env.status !== 'unlinked')

    return {
      environments: [local, ...remotes]
    }
  }

  /**
   * Initiates a host-card environment pairing workflow (`status: 'pending'`).
   * NEVER asks for or accepts pairing codes / plaintext Bearer tokens via chat/MCP args.
   */
  async linkEnvironment(
    caller: OrchestrationCallerContext,
    request: OrchestrationEnvironmentLinkRequest
  ): Promise<OrchestrationEnvironmentLinkResult> {
    const rawUrl = request.url?.trim() || ''
    let validatedUrl: URL
    try {
      validatedUrl = assertValidA2AUrl(rawUrl, { allowHttpLoopback: true })
    } catch (error) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        error instanceof Error ? error.message : 'Invalid remote environment A2A URL'
      )
    }

    const requestedAccess: OrchestrationEnvironmentAccess = request.requestedAccess ?? 'read-only'
    if (!(ORCHESTRATION_ENVIRONMENT_ACCESS_LEVELS as readonly string[]).includes(requestedAccess)) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Invalid requestedAccess '${String(requestedAccess)}'`
      )
    }
    if (
      comparePermissionLevel(accessToPermissionLevel(requestedAccess), caller.permissionCeiling) > 0
    ) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden,
        `Requested environment access '${requestedAccess}' exceeds caller ceiling '${caller.permissionCeiling}'`
      )
    }

    const now = this.clock.now()
    const environmentId = `env_${randomUUID().slice(0, 12)}`
    const pairingCardId = `pair_${randomUUID()}`
    const label = request.label?.trim() || validatedUrl.host

    const db = this.requireDb()
    await this.scheduleWrite('session-orchestration:link-environment', async () => {
      await db.insert(orchestrationEnvironments).values({
        id: environmentId,
        label,
        endpointUrl: validatedUrl.toString(),
        accessCeiling: requestedAccess,
        status: 'pending',
        preferencesJson: JSON.stringify({ defaultStartFromOrigin: false }),
        tokenKeyRef: null,
        lastSeenAt: null,
        createdAt: now,
        updatedAt: now
      })
    })

    const envRecord: OrchestrationEnvironmentRecord = {
      environmentId,
      label,
      endpointUrl: validatedUrl.toString(),
      accessCeiling: requestedAccess,
      status: 'pending',
      preferences: { defaultStartFromOrigin: false },
      isLocal: false,
      lastSeenAt: null,
      createdAt: now,
      updatedAt: now
    }

    this.onPairingCardRequested?.({
      pairingCardId,
      environmentId,
      label,
      url: validatedUrl.toString(),
      ...(request.hint?.trim() ? { hint: request.hint.trim() } : {}),
      requestedAccess,
      createdAt: now
    })

    return {
      environment: envRecord,
      pairingCardId,
      status: 'pending'
    }
  }

  /**
   * Host-only confirmation completing environment pairing: encrypts the remote Bearer token
   * into `local-secret` (`AES-256-GCM`), verifies reachability within 3s, and transitions
   * the environment to `'online'`.
   */
  async completeEnvironmentLink(
    caller: OrchestrationCallerContext,
    input: {
      environmentId: string
      bearerToken: string
      accessCeiling?: OrchestrationEnvironmentAccess
    }
  ): Promise<OrchestrationEnvironmentRecord> {
    if (caller.kind !== 'human') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HumanApprovalRequired,
        'Only CoreApp Host UI human confirmation can complete environment pairing'
      )
    }

    const environmentId = input.environmentId?.trim()
    const token = input.bearerToken?.trim()
    if (!environmentId || !token) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'environmentId and non-empty bearerToken are required'
      )
    }

    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationEnvironments)
      .where(eq(orchestrationEnvironments.id, environmentId))
      .limit(1)
    const row = rows[0]
    if (!row || !row.endpointUrl) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.EnvironmentNotFound,
        `Pending environment '${environmentId}' not found`
      )
    }

    if (!this.secureStore.isAvailable()) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Local encrypted secret store is unavailable; refusing to persist unencrypted environment token'
      )
    }

    // Probe remote A2A Agent Card with strict 3-second fail-closed timeout BEFORE marking online.
    await this.probeRemoteEndpoint(row.endpointUrl, token)

    const tokenKeyRef = normalizeTokenKeyRef(environmentId)
    const persisted = await this.secureStore.setValue(tokenKeyRef, token, ENV_TOKEN_PURPOSE)
    if (!persisted) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Failed to store encrypted environment token in local-secret store'
      )
    }

    const now = this.clock.now()
    const effectiveCeiling =
      input.accessCeiling ?? (row.accessCeiling as OrchestrationEnvironmentAccess)
    await this.scheduleWrite('session-orchestration:complete-environment-link', async () => {
      await db
        .update(orchestrationEnvironments)
        .set({
          status: 'online',
          accessCeiling: effectiveCeiling,
          tokenKeyRef,
          lastSeenAt: now,
          updatedAt: now
        })
        .where(eq(orchestrationEnvironments.id, environmentId))
    })

    return await this.readEnvironment(caller, { environmentId })
  }

  async unlinkEnvironment(
    caller: OrchestrationCallerContext,
    request: OrchestrationEnvironmentUnlinkRequest
  ): Promise<OrchestrationEnvironmentUnlinkResult> {
    if (comparePermissionLevel(caller.permissionCeiling, 'workspace-write') < 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden,
        'Unlinking an environment requires at least workspace-write permission'
      )
    }

    const environmentId = request.environmentId?.trim()
    if (!environmentId || environmentId === LOCAL_ENV_ID) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'A non-local environmentId is required for unlinkEnvironment'
      )
    }

    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationEnvironments)
      .where(eq(orchestrationEnvironments.id, environmentId))
      .limit(1)
    const row = rows[0]
    if (!row) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.EnvironmentNotFound,
        `Environment '${environmentId}' not found`
      )
    }

    const token =
      row.tokenKeyRef && this.secureStore.isAvailable()
        ? await this.secureStore.getValue(row.tokenKeyRef, ENV_TOKEN_PURPOSE).catch(() => null)
        : null

    let terminatedRemoteSessions = 0
    const trackedTasks = this.activeRemoteTasksByEnv.get(environmentId)
    if (trackedTasks && trackedTasks.size > 0 && row.endpointUrl && token) {
      const client = new A2AClient({
        baseUrl: row.endpointUrl,
        token,
        timeoutMs: this.probeTimeoutMs,
        allowHttpLoopback: true
      })
      for (const taskId of trackedTasks) {
        try {
          await client.sendTask(
            {
              id: `cancel_${randomUUID()}`,
              message: {
                role: 'user',
                parts: [
                  {
                    type: 'data',
                    data: {
                      skill: 'tuff.orchestration.cancel',
                      arguments: { taskId, reason: 'Environment unlinked by controller' }
                    }
                  }
                ]
              }
            },
            { timeoutMs: this.probeTimeoutMs }
          )
          terminatedRemoteSessions += 1
        } catch {
          // Best-effort cancellation during unlink; local token revocation still proceeds.
        }
      }
      this.activeRemoteTasksByEnv.delete(environmentId)
    }

    if (this.onRevokeRemoteNode && row.endpointUrl) {
      const extraTerminated = await this.onRevokeRemoteNode({
        environmentId,
        endpointUrl: row.endpointUrl,
        token
      }).catch(() => 0)
      terminatedRemoteSessions += extraTerminated
    }

    if (row.tokenKeyRef && this.secureStore.isAvailable()) {
      await this.secureStore.setValue(row.tokenKeyRef, null, ENV_TOKEN_PURPOSE).catch(() => false)
    }

    const now = this.clock.now()
    await this.scheduleWrite('session-orchestration:unlink-environment', async () => {
      await db
        .update(orchestrationEnvironments)
        .set({
          status: 'unlinked',
          tokenKeyRef: null,
          updatedAt: now
        })
        .where(eq(orchestrationEnvironments.id, environmentId))
    })

    return {
      environmentId,
      unlinked: true,
      terminatedRemoteSessions
    }
  }

  async updateEnvironmentPreferences(
    caller: OrchestrationCallerContext,
    request: OrchestrationEnvironmentPreferencesUpdateRequest
  ): Promise<OrchestrationEnvironmentRecord> {
    if (comparePermissionLevel(caller.permissionCeiling, 'workspace-write') < 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden,
        'Updating environment preferences requires at least workspace-write permission'
      )
    }
    const envId = request.environmentId?.trim() || LOCAL_ENV_ID
    const db = this.requireDb()
    const now = this.clock.now()

    if (envId === LOCAL_ENV_ID) {
      const current = await this.getLocalEnvironmentRecord()
      const merged: OrchestrationEnvironmentPreferences = {
        ...current.preferences,
        ...request.preferences
      }
      await this.scheduleWrite('session-orchestration:update-local-env-prefs', async () => {
        await db
          .insert(orchestrationEnvironments)
          .values({
            id: LOCAL_ENV_ID,
            label: 'Local Workstation',
            endpointUrl: null,
            accessCeiling: 'full',
            status: 'online',
            preferencesJson: JSON.stringify(merged),
            tokenKeyRef: null,
            lastSeenAt: now,
            createdAt: now,
            updatedAt: now
          })
          .onConflictDoUpdate({
            target: orchestrationEnvironments.id,
            set: {
              preferencesJson: JSON.stringify(merged),
              updatedAt: now
            }
          })
      })
      return await this.getLocalEnvironmentRecord()
    }

    const rows = await db
      .select()
      .from(orchestrationEnvironments)
      .where(eq(orchestrationEnvironments.id, envId))
      .limit(1)
    if (!rows[0]) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.EnvironmentNotFound,
        `Environment '${envId}' not found`
      )
    }
    const merged: OrchestrationEnvironmentPreferences = {
      ...parsePreferences(rows[0].preferencesJson),
      ...request.preferences
    }
    await this.scheduleWrite('session-orchestration:update-env-prefs', async () => {
      await db
        .update(orchestrationEnvironments)
        .set({
          preferencesJson: JSON.stringify(merged),
          updatedAt: now
        })
        .where(eq(orchestrationEnvironments.id, envId))
    })
    return await this.readEnvironment(caller, { environmentId: envId })
  }

  private async probeRemoteEndpoint(endpointUrl: string, token: string): Promise<A2AAgentCard> {
    const client = new A2AClient({
      baseUrl: endpointUrl,
      token,
      timeoutMs: this.probeTimeoutMs,
      allowHttpLoopback: true
    })
    try {
      return await client.discoverAgentCard({ timeoutMs: this.probeTimeoutMs })
    } catch (error) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.EnvironmentUnreachable,
        `Remote environment at '${endpointUrl}' failed reachability probe within ${this.probeTimeoutMs}ms: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  /**
   * Routes a remote orchestration A2A skill invocation (`tuff.orchestration.*`) to a linked
   * remote Tuff node over authenticated JSON-RPC 2.0, enforcing `accessCeiling`, fail-closed
   * 3s offline detection, and active remote task tracking for unlink revocation.
   */
  async invokeRemoteSkill(params: {
    environmentId: string
    skillId: RemoteOrchestrationSkillId
    arguments: Record<string, unknown>
    requiredAccess: OrchestrationEnvironmentAccess
    signal?: AbortSignal
  }): Promise<{ taskId: string; status: string; data: Record<string, unknown> }> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(orchestrationEnvironments)
      .where(eq(orchestrationEnvironments.id, params.environmentId))
      .limit(1)
    const row = rows[0]
    if (!row) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.EnvironmentNotFound,
        `Remote environment '${params.environmentId}' not found`
      )
    }
    if (row.status === 'unlinked' || !row.tokenKeyRef || !row.endpointUrl) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.EnvironmentUnlinked,
        `Remote environment '${params.environmentId}' is unlinked or pending pairing`
      )
    }
    const ceiling = row.accessCeiling as OrchestrationEnvironmentAccess
    if (comparePermissionLevel(accessToPermissionLevel(params.requiredAccess), ceiling) > 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden,
        `Action requiring '${params.requiredAccess}' exceeds remote environment '${params.environmentId}' accessCeiling '${ceiling}'`
      )
    }

    const token = await this.secureStore.getValue(row.tokenKeyRef, ENV_TOKEN_PURPOSE)
    if (!token) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.EnvironmentUnlinked,
        `Encrypted credential missing for remote environment '${params.environmentId}'`
      )
    }

    const client = new A2AClient({
      baseUrl: row.endpointUrl,
      token,
      timeoutMs: this.probeTimeoutMs,
      allowHttpLoopback: true
    })

    const requestId = `fed_${randomUUID()}`
    try {
      const task = await client.sendTask(
        {
          id: requestId,
          message: {
            role: 'user',
            parts: [
              {
                type: 'data',
                data: {
                  skill: params.skillId,
                  arguments: params.arguments
                }
              }
            ]
          }
        },
        { timeoutMs: this.probeTimeoutMs, signal: params.signal }
      )

      const now = this.clock.now()
      await this.scheduleWrite('session-orchestration:touch-env-seen', async () => {
        await db
          .update(orchestrationEnvironments)
          .set({ status: 'online', lastSeenAt: now, updatedAt: now })
          .where(eq(orchestrationEnvironments.id, params.environmentId))
      })

      let responseData: Record<string, unknown> = {}
      const statusMsg = task.status.message
      if (statusMsg) {
        for (const part of statusMsg.parts) {
          if (part.type === 'data' && part.data) {
            responseData = { ...responseData, ...part.data }
          }
        }
      }
      if (task.artifacts) {
        for (const artifact of task.artifacts) {
          for (const part of artifact.parts) {
            if (part.type === 'data' && part.data) {
              responseData = { ...responseData, ...part.data }
            }
          }
        }
      }

      const remoteTaskId =
        typeof responseData.taskId === 'string' && responseData.taskId.trim()
          ? responseData.taskId.trim()
          : null
      if (params.skillId === 'tuff.orchestration.delegate' && remoteTaskId) {
        const set = this.activeRemoteTasksByEnv.get(params.environmentId) ?? new Set<string>()
        set.add(remoteTaskId)
        this.activeRemoteTasksByEnv.set(params.environmentId, set)
      }

      return {
        taskId: task.id,
        status: task.status.state,
        data: responseData
      }
    } catch (error) {
      if (error instanceof A2AHttpError && (error.status === 401 || error.status === 403)) {
        await this.scheduleWrite('session-orchestration:mark-env-offline', async () => {
          await db
            .update(orchestrationEnvironments)
            .set({ status: 'offline', updatedAt: this.clock.now() })
            .where(eq(orchestrationEnvironments.id, params.environmentId))
        })
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.UnauthorizedCaller,
          `Remote environment '${params.environmentId}' rejected authentication (HTTP ${error.status})`
        )
      }
      await this.scheduleWrite('session-orchestration:mark-env-offline', async () => {
        await db
          .update(orchestrationEnvironments)
          .set({ status: 'offline', updatedAt: this.clock.now() })
          .where(eq(orchestrationEnvironments.id, params.environmentId))
      })
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.EnvironmentUnreachable,
        `Remote environment '${params.environmentId}' unreachable within ${this.probeTimeoutMs}ms: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
}

export interface OrchestrationA2AFederationNodeHandlers {
  capabilities: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  delegate: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  send: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  read: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  cancel: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
}

export interface OrchestrationA2AFederationNodeHandle {
  url: string
  rpcUrl: string
  token: string
  revokeToken: () => void
  close: () => Promise<void>
}

function extractSkillPayload(message: A2AMessage): {
  skill: string | null
  args: Record<string, unknown>
} {
  let skill: string | null = null
  let args: Record<string, unknown> = {}
  for (const part of message.parts) {
    if (part.type !== 'data') continue
    if (typeof part.data.skill === 'string') {
      skill = part.data.skill.trim()
    }
    if (
      part.data.arguments &&
      typeof part.data.arguments === 'object' &&
      !Array.isArray(part.data.arguments)
    ) {
      args = { ...args, ...(part.data.arguments as Record<string, unknown>) }
    }
  }
  return { skill, args }
}

/**
 * Starts a loopback/authenticated A2A Orchestration Federation Node exposing the 5 opt-in
 * `tuff.orchestration.*` skills with live Bearer token verification and immediate revocation (L026).
 */
export async function startOrchestrationA2AFederationNode(options: {
  name?: string
  port?: number
  token?: string
  handlers: OrchestrationA2AFederationNodeHandlers
}): Promise<OrchestrationA2AFederationNodeHandle> {
  const initialToken = options.token?.trim() || randomBytes(32).toString('hex')
  let activeToken = initialToken

  const handle: A2AServerHandle = await startA2AServer({
    host: A2A_DEFAULT_BIND_ADDRESS,
    port: options.port ?? 0,
    token: initialToken,
    getToken: () => activeToken,
    agentCard: (ctx) => ({
      name: options.name ?? 'Tuff Orchestration Federation Node',
      description: 'Authenticated Tuff A2A orchestration worker node',
      url: ctx.url,
      version: '1.0.0',
      protocolVersion: A2A_PROTOCOL_VERSION,
      capabilities: {
        streaming: false,
        pushNotifications: false,
        stateTransitionHistory: false
      },
      defaultInputModes: ['application/json'],
      defaultOutputModes: ['application/json'],
      authentication: { schemes: ['bearer'] },
      skills: REMOTE_ORCHESTRATION_A2A_SKILLS.map((id) => ({
        id,
        name: id,
        description: `Remote orchestration skill ${id}`,
        tags: ['orchestration', 'federation']
      }))
    }),
    executor: async (ctx) => {
      const { skill, args } = extractSkillPayload(ctx.message)
      try {
        let result: Record<string, unknown>
        switch (skill) {
          case 'tuff.orchestration.capabilities':
            result = await options.handlers.capabilities(args)
            break
          case 'tuff.orchestration.delegate':
            result = await options.handlers.delegate(args)
            break
          case 'tuff.orchestration.send':
            result = await options.handlers.send(args)
            break
          case 'tuff.orchestration.read':
            result = await options.handlers.read(args)
            break
          case 'tuff.orchestration.cancel':
            result = await options.handlers.cancel(args)
            break
          default:
            ctx.updateStatus(
              'failed',
              {
                role: 'agent',
                parts: [
                  { type: 'text', text: `Unsupported orchestration skill '${String(skill)}'` }
                ]
              },
              { final: true }
            )
            return
        }

        ctx.addArtifact({
          name: skill,
          parts: [{ type: 'data', data: result }]
        })
        ctx.updateStatus(
          'completed',
          {
            role: 'agent',
            parts: [
              { type: 'text', text: `Completed ${skill}` },
              { type: 'data', data: result }
            ]
          },
          { final: true }
        )
      } catch (error) {
        ctx.updateStatus(
          'failed',
          {
            role: 'agent',
            parts: [
              {
                type: 'text',
                text: error instanceof Error ? error.message : String(error)
              }
            ]
          },
          { final: true }
        )
      }
    }
  })

  return {
    url: handle.origin,
    rpcUrl: handle.url,
    token: initialToken,
    revokeToken: () => {
      // Rotate to an unguessable ephemeral sentinel so any previously issued token returns 401 immediately.
      activeToken = randomBytes(32).toString('hex')
    },
    close: () => handle.close()
  }
}
