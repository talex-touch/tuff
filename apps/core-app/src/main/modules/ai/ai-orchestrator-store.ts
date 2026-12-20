import {
  isAiRuntimeProviderId,
  type AiAgentProfile,
  type AiAutomationDefinition,
  type AiAutomationRunRecord,
  type AiImportApplyResult,
  type AiImportCandidate,
  type AiImportItemKind,
  type AiImportScanResult,
  type AiImportSecretDescriptor,
  type AiImportedConfigItem,
  type AiOrchestratorEvent,
  type AiOrchestratorRunListRequest,
  type AiOrchestratorRunRecord,
  type AiOrchestratorRunStatus,
  type AiRuntimeProviderId,
  type AiSessionHistoryMessage
} from '@talex-touch/utils/types/ai-orchestrator'
import type { LocalAiCliProviderId } from '@talex-touch/utils/transport/events/local-ai-cli'
import { createHash, randomUUID } from 'node:crypto'
import { StorageList } from '@talex-touch/utils'
import {
  isExplicitLocalAiCliProviderPreference,
  LOCAL_AI_CLI_PROVIDER_PREFERENCE_VERSION,
  normalizeLocalAiCliSetting,
  type AppSetting,
  type LocalAiCliProviderSetting
} from '@talex-touch/utils/common/storage/entity/app-settings'
import { app } from 'electron'
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  lt,
  ne,
  notExists,
  or,
  sql
} from 'drizzle-orm'
import type { MainDatabase } from '../../db/db-write'
import { scheduleDbWrite } from '../../db/db-write'
import {
  aiAgentProfiles,
  aiAutomationRuns,
  aiAutomations,
  aiImportItems,
  aiImportRevisions,
  aiImportScans,
  aiImportSources,
  aiOrchestratorEvents,
  aiOrchestratorRunMessages,
  aiOrchestratorRuns
} from '../../db/schema'
import { resolveRuntimeRootPath } from '../../utils/app-root-path'
import { getSecureStoreValue, setSecureStoreValue } from '../../utils/secure-store'
import { databaseModule } from '../database'
import { normalizeAutomationPolicy } from './ai-automation-policy'
import type { AiPreparedImportItem } from './ai-import-types'
import {
  localAiCliProviderForKind,
  resolveCliProfileKind,
  resolveCliRuntimeProviderForProfile
} from './cli-runtime/driver-resolver'
import { LOCAL_CLI_PROFILE_SPECS } from './providers/pi-cli-runtime'

const DEFAULT_PROFILE_ID = 'default-pi'
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000

/**
 * Origin marker for items the user typed in rather than imported. It doubles as
 * the source id so `listActiveImportCandidates`, which is only ever asked about
 * scanned sources, can never sweep a hand-entered item into an import decision.
 */
const MANUAL_ORIGIN_ID = 'manual'
/**
 * An item row needs a revision, which needs a scan; a hand-entered server has
 * neither. One synthetic pair anchors all of them — and must be excluded from
 * any future scan retention pass, since both foreign keys cascade on delete.
 */
const MANUAL_SCAN_ID = 'manual'
const MANUAL_REVISION_ID = 'manual'

export interface ManualImportedItemInput {
  /** Caller-allocated so secret references can be derived before the write. */
  itemId: string
  kind: AiImportItemKind
  name: string
  projection: Record<string, unknown>
  /** Must already be redacted: this is persisted verbatim. */
  snapshot: Record<string, unknown>
  secrets: AiImportSecretDescriptor[]
  fingerprint: string
}

/** What an apply that adds servers to an imported MCP file needs its commit to honour. */
export interface AiPreparedImportCommitOptions {
  /**
   * Candidates whose stored item comes out switched on, whatever its switch said before: a server
   * picked from a file that was off as a whole can only run if the file's item runs.
   */
  activate?: ReadonlySet<string>
  /**
   * By candidate id, the current item the pick was merged with, or `null` when there was none. The
   * commit is refused when that item changed in the meantime: a server switched on or off between
   * that read and this write would otherwise be silently undone.
   */
  basedOn?: ReadonlyMap<string, { itemId: string; updatedAt: number; active: boolean } | null>
}

export interface AiOrchestratorRunPrivacySnapshot {
  runId: string
  status: AiOrchestratorRunStatus
  revision: string
  eventCount: number
}

export type AiOrchestratorRunPrivacyDeleteDisposition =
  | 'deleted'
  | 'not-found'
  | 'stale'
  | 'protected'

export interface AiOrchestratorRunPrivacyDeleteResult {
  disposition: AiOrchestratorRunPrivacyDeleteDisposition
  deletedEventCount: number
}

export interface AiOrchestratorRunRetentionCursor {
  updatedAt: number
  runId: string
}

export interface AiOrchestratorRunRetentionCandidate {
  runId: string
  updatedAt: number
  eventCount: number
  byteCount: number
}

export interface AiOrchestratorRunRetentionPage {
  candidates: AiOrchestratorRunRetentionCandidate[]
  cursor?: AiOrchestratorRunRetentionCursor
  hasMore: boolean
}

export interface AiOrchestratorRunRetentionDeleteResult {
  deletedRunIds: string[]
  deletedEventCountByRunId: Record<string, number>
  deletedEventCount: number
}

export interface AiOrchestratorRunRetentionSummary {
  eligibleRunCount: number
  eligibleByteCount: number
  protectedRunCount: number
  bounded: boolean
}

export interface AiOrchestratorStorePrivacyDependencies {
  readonly getDb: () => MainDatabase
  readonly scheduleWrite: typeof scheduleDbWrite
}

export interface LocalAiCliPreferenceSnapshot {
  enabled: boolean
  /**
   * Providers with an explicit user preference (enabled=true, or explicitly disabled by user).
   * Untouched schema-default `false` entries are omitted so they never hide installed CLIs.
   */
  providers: Partial<Record<LocalAiCliProviderId, { enabled: boolean }>>
  /**
   * Untouched legacy default-`false` providers found on a pre-versioned config while
   * `localAiCli.enabled === true`. Reconciled once to restore installed profiles that the
   * legacy convergence pass wrongly flipped to disabled.
   */
  legacyDefaultDisabledProviders?: readonly LocalAiCliProviderId[]
}

export interface LocalAiCliPreferenceBridge {
  readonly read: () =>
    | LocalAiCliPreferenceSnapshot
    | null
    | Promise<LocalAiCliPreferenceSnapshot | null>
  readonly writeProviderEnabled?: (
    providerId: LocalAiCliProviderId,
    enabled: boolean
  ) => void | Promise<void>
  readonly markLegacyDefaultsReconciled?: () => void | Promise<void>
}

export interface LocalAiCliStorageAdapter {
  readonly getAppSetting: () => AppSetting | null | undefined
  readonly saveAppSetting: (next: AppSetting) => void
}

export function projectLocalAiCliPreferences(
  rawLocalAiCli: unknown
): LocalAiCliPreferenceSnapshot | null {
  if (!rawLocalAiCli) return null
  const normalized = normalizeLocalAiCliSetting(rawLocalAiCli)
  const needsLegacyDefaultReconciliation =
    normalized.enabled === true &&
    (normalized.providerPreferenceVersion ?? 0) < LOCAL_AI_CLI_PROVIDER_PREFERENCE_VERSION

  const providers: Partial<Record<LocalAiCliProviderId, { enabled: boolean }>> = {}
  const legacyDefaultDisabledProviders: LocalAiCliProviderId[] = []

  for (const [providerId, entry] of Object.entries(normalized.providers) as Array<
    [LocalAiCliProviderId, LocalAiCliProviderSetting]
  >) {
    if (isExplicitLocalAiCliProviderPreference(entry)) {
      providers[providerId] = { enabled: entry.enabled }
    } else if (needsLegacyDefaultReconciliation && entry.enabled === false) {
      legacyDefaultDisabledProviders.push(providerId)
    }
  }

  return {
    enabled: normalized.enabled,
    providers,
    ...(legacyDefaultDisabledProviders.length > 0 ? { legacyDefaultDisabledProviders } : {})
  }
}

export function createStorageLocalAiCliPreferenceBridge(
  storage: LocalAiCliStorageAdapter
): LocalAiCliPreferenceBridge {
  return {
    read: () => {
      try {
        const appSetting = storage.getAppSetting()
        return projectLocalAiCliPreferences(appSetting?.localAiCli)
      } catch {
        return null
      }
    },
    writeProviderEnabled: (providerId: LocalAiCliProviderId, enabled: boolean) => {
      try {
        const appSetting = storage.getAppSetting()
        if (!appSetting) return
        const current = normalizeLocalAiCliSetting(appSetting.localAiCli)
        const prev = current.providers[providerId]
        if (!prev) return

        if (current.enabled === true) {
          if (prev.enabled === enabled && prev.enabledSource === 'user') return
          const nextLocalAiCli = {
            ...current,
            providers: {
              ...current.providers,
              [providerId]: {
                ...prev,
                enabled,
                enabledSource: 'user' as const
              }
            },
            ...(!enabled && current.defaultProvider === providerId ? { defaultProvider: null } : {})
          }
          storage.saveAppSetting({
            ...appSetting,
            localAiCli: nextLocalAiCli
          })
          return
        }

        if (!enabled) {
          if (prev.enabled === false && prev.enabledSource === 'user') return
          const nextLocalAiCli = {
            ...current,
            providers: {
              ...current.providers,
              [providerId]: {
                ...prev,
                enabled: false,
                enabledSource: 'user' as const
              }
            },
            ...(current.defaultProvider === providerId ? { defaultProvider: null } : {})
          }
          storage.saveAppSetting({
            ...appSetting,
            localAiCli: nextLocalAiCli
          })
          return
        }

        // Master switch is off and the user re-enabled the profile in Home: clear any prior
        // explicit-disable provenance without silently opting the provider into Local AI CLI.
        if (prev.enabledSource === 'user' && prev.enabled === false) {
          const { enabledSource: _omitted, ...clearedProvider } = prev
          void _omitted
          storage.saveAppSetting({
            ...appSetting,
            localAiCli: {
              ...current,
              providers: {
                ...current.providers,
                [providerId]: clearedProvider
              }
            }
          })
        }
      } catch {
        // Best-effort convergence: storage unavailability in headless tests never fails profile save.
      }
    },
    markLegacyDefaultsReconciled: () => {
      try {
        const appSetting = storage.getAppSetting()
        if (!appSetting?.localAiCli) return
        const current = normalizeLocalAiCliSetting(appSetting.localAiCli)
        if ((current.providerPreferenceVersion ?? 0) >= LOCAL_AI_CLI_PROVIDER_PREFERENCE_VERSION) {
          return
        }
        const nextProviders = Object.fromEntries(
          (
            Object.entries(current.providers) as Array<
              [LocalAiCliProviderId, LocalAiCliProviderSetting]
            >
          ).map(([providerId, entry]) => [
            providerId,
            entry.enabled === true && entry.enabledSource !== 'user'
              ? { ...entry, enabledSource: 'user' as const }
              : entry
          ])
        ) as Record<LocalAiCliProviderId, LocalAiCliProviderSetting>
        storage.saveAppSetting({
          ...appSetting,
          localAiCli: {
            ...current,
            providerPreferenceVersion: LOCAL_AI_CLI_PROVIDER_PREFERENCE_VERSION,
            providers: nextProviders
          }
        })
      } catch {
        // Best-effort convergence: never fail profile sync when storage is unavailable.
      }
    }
  }
}

const DEFAULT_PRIVACY_DEPENDENCIES: AiOrchestratorStorePrivacyDependencies = Object.freeze({
  getDb: () => databaseModule.getDb(),
  scheduleWrite: scheduleDbWrite
})

const DEFAULT_LOCAL_AI_CLI_PREFERENCES: LocalAiCliPreferenceBridge = Object.freeze({
  read: async () => {
    try {
      const { getMainConfig, saveMainConfig } = await import('../storage')
      return await createStorageLocalAiCliPreferenceBridge({
        getAppSetting: () => getMainConfig(StorageList.APP_SETTING),
        saveAppSetting: (next) => saveMainConfig(StorageList.APP_SETTING, next)
      }).read()
    } catch {
      return null
    }
  },
  writeProviderEnabled: async (providerId: LocalAiCliProviderId, enabled: boolean) => {
    try {
      const { getMainConfig, saveMainConfig } = await import('../storage')
      await createStorageLocalAiCliPreferenceBridge({
        getAppSetting: () => getMainConfig(StorageList.APP_SETTING),
        saveAppSetting: (next) => saveMainConfig(StorageList.APP_SETTING, next)
      }).writeProviderEnabled?.(providerId, enabled)
    } catch {
      // Best-effort convergence: storage unavailability in headless tests never fails profile save.
    }
  },
  markLegacyDefaultsReconciled: async () => {
    try {
      const { getMainConfig, saveMainConfig } = await import('../storage')
      await createStorageLocalAiCliPreferenceBridge({
        getAppSetting: () => getMainConfig(StorageList.APP_SETTING),
        saveAppSetting: (next) => saveMainConfig(StorageList.APP_SETTING, next)
      }).markLegacyDefaultsReconciled?.()
    } catch {
      // Best-effort convergence: never fail profile sync when storage is unavailable.
    }
  }
})

const TERMINAL_ORCHESTRATOR_RUN_STATUSES: AiOrchestratorRunStatus[] = [
  'completed',
  'failed',
  'cancelled',
  'interrupted'
]
const MAX_RETENTION_PAGE_SIZE = 200

type OrchestratorRunPrivacyState = typeof aiOrchestratorRuns.$inferSelect & {
  eventCount: number
  maxEventSeq: number
  maxEventCreatedAt: number
}

interface OrchestratorRunRetentionCandidateRow {
  runId: string
  updatedAt: number
  eventCount: number
  byteCount: number
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function serializeJson(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value)
}

async function removeSecureStoreRefs(authRefs: Iterable<string>): Promise<() => Promise<void>> {
  const rootPath = resolveRuntimeRootPath(app)
  const removed: Array<{ authRef: string; previousValue: string }> = []
  const restore = async (): Promise<void> => {
    const failed: string[] = []
    for (const { authRef, previousValue } of [...removed].reverse()) {
      if (!(await setSecureStoreValue(rootPath, authRef, previousValue, 'ai-import-secret')))
        failed.push(authRef)
    }
    if (failed.length > 0)
      throw new Error(`Failed to restore imported secret references: ${failed.join(', ')}`)
  }

  try {
    for (const authRef of new Set(authRefs)) {
      const previousValue = await getSecureStoreValue(rootPath, authRef, 'ai-import-secret')
      if (!(await setSecureStoreValue(rootPath, authRef, null, 'ai-import-secret')))
        throw new Error(`Failed to remove imported secret reference ${authRef}`)
      if (previousValue !== null) removed.push({ authRef, previousValue })
    }
  } catch (error) {
    await restore()
    throw error
  }
  return restore
}

function normalizeLimit(limit?: number): number {
  if (!Number.isFinite(limit)) return 50
  return Math.max(1, Math.min(200, Math.floor(limit as number)))
}

function normalizeRetentionLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 50
  return Math.max(1, Math.min(MAX_RETENTION_PAGE_SIZE, Math.floor(limit)))
}

function isTerminalOrchestratorRunStatus(status: string): status is AiOrchestratorRunStatus {
  return TERMINAL_ORCHESTRATOR_RUN_STATUSES.includes(status as AiOrchestratorRunStatus)
}

async function readOrchestratorRunPrivacyState(
  db: Pick<MainDatabase, 'all'>,
  runId: string
): Promise<OrchestratorRunPrivacyState | null> {
  const rows = await db.all<OrchestratorRunPrivacyState>(sql`
    SELECT
      r.id AS "id",
      r.automation_id AS "automationId",
      r.session_id AS "sessionId",
      r.objective AS "objective",
      r.profile_id AS "profileId",
      r.runtime_provider AS "runtimeProvider",
      r.cwd AS "cwd",
      r.status AS "status",
      r.output AS "output",
      r.error AS "error",
      r.usage AS "usage",
      r.metadata AS "metadata",
      r.parent_run_id AS "parentRunId",
      r.delegation_plan AS "delegationPlan",
      r.approval_reason AS "approvalReason",
      r.created_at AS "createdAt",
      r.started_at AS "startedAt",
      r.completed_at AS "completedAt",
      r.updated_at AS "updatedAt",
      (SELECT COUNT(*) FROM ai_orchestrator_events e WHERE e.run_id = r.id) AS "eventCount",
      COALESCE((SELECT MAX(e.seq) FROM ai_orchestrator_events e WHERE e.run_id = r.id), 0) AS "maxEventSeq",
      COALESCE((SELECT MAX(e.created_at) FROM ai_orchestrator_events e WHERE e.run_id = r.id), 0) AS "maxEventCreatedAt"
    FROM ai_orchestrator_runs r
    WHERE r.id = ${runId}
    LIMIT 1
  `)
  const row = rows[0]
  if (!row) return null
  return {
    ...row,
    eventCount: Math.max(0, Number(row.eventCount)),
    maxEventSeq: Math.max(0, Number(row.maxEventSeq)),
    maxEventCreatedAt: Math.max(0, Number(row.maxEventCreatedAt))
  }
}

function createOrchestratorRunPrivacyRevision(state: OrchestratorRunPrivacyState): string {
  const rootFields = [
    state.id,
    state.automationId,
    state.sessionId,
    state.objective,
    state.profileId,
    state.runtimeProvider,
    state.cwd,
    state.status,
    state.output,
    state.error,
    state.usage,
    state.metadata,
    state.parentRunId,
    state.delegationPlan,
    state.approvalReason,
    state.createdAt,
    state.startedAt,
    state.completedAt,
    state.updatedAt,
    state.eventCount,
    state.maxEventSeq,
    state.maxEventCreatedAt
  ]
  return createHash('sha256').update(JSON.stringify(rootFields)).digest('hex')
}

async function queryOrchestratorRunRetentionCandidates(
  db: Pick<MainDatabase, 'all'>,
  cutoffMs: number,
  cursor: AiOrchestratorRunRetentionCursor | undefined,
  limit: number
): Promise<{ candidates: AiOrchestratorRunRetentionCandidate[]; hasMore: boolean }> {
  const normalizedLimit = normalizeRetentionLimit(limit)
  const cursorClause = cursor
    ? sql`AND (r.updated_at > ${cursor.updatedAt} OR (r.updated_at = ${cursor.updatedAt} AND r.id > ${cursor.runId}))`
    : sql``
  const rows = await db.all<OrchestratorRunRetentionCandidateRow>(sql`
    SELECT
      r.id AS "runId",
      r.updated_at AS "updatedAt",
      (SELECT COUNT(*) FROM ai_orchestrator_events e WHERE e.run_id = r.id) AS "eventCount",
      length(CAST(COALESCE(r.objective, '') AS BLOB)) +
        length(CAST(COALESCE(r.cwd, '') AS BLOB)) +
        length(CAST(COALESCE(r.output, '') AS BLOB)) +
        length(CAST(COALESCE(r.error, '') AS BLOB)) +
        length(CAST(COALESCE(r.usage, '') AS BLOB)) +
        length(CAST(COALESCE(r.metadata, '') AS BLOB)) +
        length(CAST(COALESCE(r.delegation_plan, '') AS BLOB)) +
        length(CAST(COALESCE(r.approval_reason, '') AS BLOB)) +
        COALESCE((
          SELECT SUM(length(CAST(COALESCE(e.payload, '') AS BLOB)))
          FROM ai_orchestrator_events e
          WHERE e.run_id = r.id
        ), 0) +
        COALESCE((
          SELECT SUM(length(CAST(m.envelope AS BLOB)))
          FROM ai_orchestrator_run_messages m
          WHERE m.run_id = r.id
        ), 0) AS "byteCount"
    FROM ai_orchestrator_runs AS r INDEXED BY idx_ai_orchestrator_runs_retention
    WHERE r.status IN ('completed', 'failed', 'cancelled', 'interrupted')
      AND r.updated_at < ${cutoffMs}
      AND NOT EXISTS (
        SELECT 1
        FROM ai_orchestrator_events fresh_event
        WHERE fresh_event.run_id = r.id
          AND fresh_event.created_at >= ${cutoffMs}
      )
      ${cursorClause}
    ORDER BY r.updated_at, r.id
    LIMIT ${normalizedLimit + 1}
  `)
  const hasMore = rows.length > normalizedLimit
  return {
    candidates: rows.slice(0, normalizedLimit).map((row) => ({
      runId: String(row.runId),
      updatedAt: Number(row.updatedAt),
      eventCount: Math.max(0, Number(row.eventCount)),
      byteCount: Math.max(0, Number(row.byteCount))
    })),
    hasMore
  }
}

function resolvePersistedProfileRuntimeProvider(
  profileId: string,
  candidate?: unknown
): AiRuntimeProviderId {
  if (resolveCliProfileKind(profileId) !== null) {
    return resolveCliRuntimeProviderForProfile(profileId)
  }
  return isAiRuntimeProviderId(candidate) ? candidate : 'pi-core'
}

function mapProfile(row: typeof aiAgentProfiles.$inferSelect): AiAgentProfile {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    runtimeProvider: resolvePersistedProfileRuntimeProvider(row.id, row.runtimeProvider),
    enabled: row.enabled,
    systemPrompt: row.systemPrompt ?? undefined,
    modelPreference: parseJson(row.modelPreference, []),
    allowedToolIds: parseJson(row.allowedToolIds, []),
    enabledSkillIds: parseJson(row.enabledSkillIds, []),
    permissionPolicy: parseJson(row.permissionPolicy, {
      mode: 'manual',
      allowedPermissions: []
    }),
    timeoutMs: row.timeoutMs,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

function mapImportedItem(row: typeof aiImportItems.$inferSelect): AiImportedConfigItem {
  return {
    id: row.id,
    candidateId: row.candidateId,
    sourceId: row.sourceId,
    provider: row.provider as AiImportedConfigItem['provider'],
    sourceScope: row.scope as AiImportedConfigItem['sourceScope'],
    targetScope: row.targetScope as AiImportedConfigItem['targetScope'],
    workspaceRoot: row.workspaceRoot ?? undefined,
    kind: row.kind as AiImportedConfigItem['kind'],
    name: row.name,
    alias: row.alias ?? undefined,
    sourceKey: row.sourceKey,
    contentRef: row.contentRef ?? undefined,
    normalizedProjection: parseJson(row.projection, undefined),
    secrets: parseJson(row.secrets, []),
    state: row.state as AiImportedConfigItem['state'],
    revisionId: row.revisionId,
    active: row.active,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

function mapAutomation(row: typeof aiAutomations.$inferSelect): AiAutomationDefinition {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    objective: row.objective,
    input: parseJson(row.input, undefined),
    profileId: row.profileId,
    trigger: parseJson(row.trigger, { type: 'startup' }),
    approvalMode: row.approvalMode as AiAutomationDefinition['approvalMode'],
    cwd: row.cwd ?? undefined,
    timeoutMs: row.timeoutMs ?? undefined,
    metadata: parseJson(row.metadata, undefined),
    policy: normalizeAutomationPolicy(
      {
        profileId: row.profileId,
        cwd: row.cwd ?? undefined,
        timeoutMs: row.timeoutMs ?? undefined
      },
      parseJson(row.policy, undefined)
    ),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

function mapOrchestratorRun(row: typeof aiOrchestratorRuns.$inferSelect): AiOrchestratorRunRecord {
  return {
    id: row.id,
    automationId: row.automationId ?? undefined,
    sessionId: row.sessionId,
    objective: row.objective,
    profileId: row.profileId,
    runtimeProvider: row.runtimeProvider as AiOrchestratorRunRecord['runtimeProvider'],
    cwd: row.cwd,
    status: row.status as AiOrchestratorRunStatus,
    output: row.output ?? undefined,
    error: row.error ?? undefined,
    usage: parseJson(row.usage, undefined),
    metadata: parseJson(row.metadata, undefined),
    parentRunId: row.parentRunId ?? undefined,
    delegationPlan: parseJson(row.delegationPlan, undefined),
    approvalReason: row.approvalReason ?? undefined,
    createdAt: row.createdAt,
    startedAt: row.startedAt ?? undefined,
    completedAt: row.completedAt ?? undefined,
    updatedAt: row.updatedAt
  }
}

function mapAutomationRun(row: typeof aiAutomationRuns.$inferSelect): AiAutomationRunRecord {
  return {
    id: row.id,
    automationId: row.automationId,
    orchestratorRunId: row.orchestratorRunId ?? undefined,
    triggerType: row.triggerType as AiAutomationRunRecord['triggerType'],
    status: row.status as AiOrchestratorRunStatus,
    approved: row.approved,
    missedCount: row.missedCount,
    payload: parseJson(row.payload, undefined),
    error: row.error ?? undefined,
    policyVersion: row.policyVersion,
    approvalReason: row.approvalReason ?? undefined,
    createdAt: row.createdAt,
    startedAt: row.startedAt ?? undefined,
    completedAt: row.completedAt ?? undefined,
    updatedAt: row.updatedAt
  }
}

export class AiOrchestratorStore {
  private readonly eventSeq = new Map<string, number>()
  private readonly profileAvailability = new Map<string, boolean>()

  constructor(
    private readonly privacyDependencies: AiOrchestratorStorePrivacyDependencies = DEFAULT_PRIVACY_DEPENDENCIES,
    private readonly localAiCliPreferences: LocalAiCliPreferenceBridge = DEFAULT_LOCAL_AI_CLI_PREFERENCES
  ) {}

  isLocalCliProfileAvailable(profileId: string): boolean | undefined {
    return this.profileAvailability.get(profileId)
  }

  async syncLocalCliProfiles(): Promise<void> {
    const now = Date.now()
    const prefs = await Promise.resolve(this.localAiCliPreferences.read()).catch(() => null)
    const legacyDefaultDisabledSet = new Set<LocalAiCliProviderId>(
      prefs?.enabled === true ? (prefs.legacyDefaultDisabledProviders ?? []) : []
    )
    let hasUnprobedLegacyCandidate = false
    const defaultTools = [
      'file.read',
      'file.write',
      'file.exists',
      'file.list',
      'file.info',
      'file.search',
      'browser.open',
      'browser.search',
      'browser.extract',
      'clipboard.readRecent',
      'clipboard.copyResult',
      'desktop.context.activeApp',
      'desktop.context.snapshot',
      'agent.delegate',
      'skill.read',
      'mcp.listTools',
      'mcp.call',
      'system.exec',
      'bash'
    ]

    for (const spec of LOCAL_CLI_PROFILE_SPECS) {
      const resolvedExecutable = spec.getExecutable()
      const isAvailable = Boolean(resolvedExecutable)
      this.profileAvailability.set(spec.id, isAvailable)
      const externalKind = spec.id === DEFAULT_PROFILE_ID ? null : resolveCliProfileKind(spec.id)
      const localProviderId = externalKind ? localAiCliProviderForKind(externalKind) : null
      if (
        localProviderId &&
        legacyDefaultDisabledSet.has(localProviderId) &&
        resolvedExecutable === undefined
      ) {
        hasUnprobedLegacyCandidate = true
      }
      const explicitProviderEnabled =
        localProviderId &&
        prefs?.enabled === true &&
        typeof prefs.providers?.[localProviderId]?.enabled === 'boolean'
          ? prefs.providers[localProviderId]!.enabled
          : undefined

      const existing = await databaseModule
        .getDb()
        .select()
        .from(aiAgentProfiles)
        .where(eq(aiAgentProfiles.id, spec.id))
        .limit(1)

      if (existing.length === 0) {
        if (isAvailable || spec.id === DEFAULT_PROFILE_ID || explicitProviderEnabled === true) {
          const isExternalCliProfile = spec.id !== DEFAULT_PROFILE_ID
          const initialEnabled = isExternalCliProfile ? (explicitProviderEnabled ?? true) : true
          await scheduleDbWrite(
            `ai-orchestrator.profile.sync.${spec.id}`,
            async () => {
              await databaseModule
                .getDb()
                .insert(aiAgentProfiles)
                .values({
                  id: spec.id,
                  name: spec.name,
                  description: spec.description,
                  runtimeProvider: resolveCliRuntimeProviderForProfile(spec.id),
                  enabled: initialEnabled,
                  systemPrompt: isExternalCliProfile ? null : spec.systemPrompt,
                  modelPreference: JSON.stringify([spec.providerId]),
                  allowedToolIds: isExternalCliProfile ? '[]' : JSON.stringify(defaultTools),
                  enabledSkillIds: '[]',
                  permissionPolicy: JSON.stringify({
                    mode: 'manual',
                    allowedPermissions: []
                  }),
                  timeoutMs: DEFAULT_TIMEOUT_MS,
                  createdAt: now,
                  updatedAt: now
                })
            },
            { priority: 'critical' }
          )
        }
      } else {
        const row = existing[0]
        // Control-Plane Convergence: NEVER clobber a user-disabled CLI profile with `isAvailable`.
        // Availability is tracked separately in `profileAvailability`; only explicit user
        // preferences converge `row.enabled`, plus a one-time reconciliation for installed CLIs
        // disabled by untouched pre-version legacy defaults.
        const isLegacyReconcile =
          spec.id !== DEFAULT_PROFILE_ID &&
          explicitProviderEnabled === undefined &&
          isAvailable &&
          localProviderId !== null &&
          legacyDefaultDisabledSet.has(localProviderId) &&
          !row.enabled
        const targetEnabled =
          spec.id === DEFAULT_PROFILE_ID
            ? undefined
            : explicitProviderEnabled !== undefined
              ? explicitProviderEnabled
              : isLegacyReconcile
                ? true
                : undefined
        const expectedRuntimeProvider = resolveCliRuntimeProviderForProfile(spec.id)
        const needsRuntimeProviderUpdate =
          spec.id !== DEFAULT_PROFILE_ID && row.runtimeProvider !== expectedRuntimeProvider
        if (
          (targetEnabled !== undefined && row.enabled !== targetEnabled) ||
          needsRuntimeProviderUpdate
        ) {
          await scheduleDbWrite(
            `ai-orchestrator.profile.sync.${spec.id}.status`,
            async () => {
              let applyEnabled = targetEnabled !== undefined && row.enabled !== targetEnabled
              if (applyEnabled && isLegacyReconcile && localProviderId) {
                const latestPrefs = await Promise.resolve(this.localAiCliPreferences.read()).catch(
                  () => null
                )
                if (latestPrefs?.providers?.[localProviderId]?.enabled === false) {
                  applyEnabled = false
                } else {
                  const latestRows = await databaseModule
                    .getDb()
                    .select()
                    .from(aiAgentProfiles)
                    .where(eq(aiAgentProfiles.id, spec.id))
                    .limit(1)
                  if (latestRows.length === 0 || latestRows[0]!.updatedAt !== row.updatedAt) {
                    applyEnabled = false
                  }
                }
              }
              if (!applyEnabled && !needsRuntimeProviderUpdate) {
                return
              }
              await databaseModule
                .getDb()
                .update(aiAgentProfiles)
                .set({
                  ...(applyEnabled ? { enabled: targetEnabled, updatedAt: now } : {}),
                  ...(needsRuntimeProviderUpdate
                    ? { runtimeProvider: expectedRuntimeProvider }
                    : {})
                })
                .where(eq(aiAgentProfiles.id, spec.id))
            },
            { priority: 'background' }
          )
        }
      }
    }

    if (
      legacyDefaultDisabledSet.size > 0 &&
      !hasUnprobedLegacyCandidate &&
      this.localAiCliPreferences.markLegacyDefaultsReconciled
    ) {
      await Promise.resolve(this.localAiCliPreferences.markLegacyDefaultsReconciled()).catch(
        () => undefined
      )
    }
  }

  async initialize(): Promise<void> {
    await this.syncLocalCliProfiles()

    const defaultProfile = await this.getProfile(DEFAULT_PROFILE_ID)
    if (defaultProfile) {
      const allowedToolIds = defaultProfile.allowedToolIds.filter(
        (toolId) => toolId !== 'cli.delegate'
      )
      const requiredToolIds = [
        'agent.delegate',
        'skill.read',
        'mcp.listTools',
        'mcp.call',
        'file.read',
        'file.write',
        'file.exists',
        'file.list',
        'file.info',
        'file.search',
        'browser.open',
        'browser.search',
        'browser.extract',
        'clipboard.readRecent',
        'clipboard.copyResult',
        'desktop.context.activeApp',
        'desktop.context.snapshot',
        'system.exec',
        'bash'
      ]
      for (const toolId of requiredToolIds) {
        if (!allowedToolIds.includes(toolId)) allowedToolIds.push(toolId)
      }
      const hasLegacyWildcardPolicy =
        defaultProfile.permissionPolicy?.mode === 'preauthorized' &&
        defaultProfile.permissionPolicy.allowedPermissions.includes('*')
      const changed =
        allowedToolIds.length !== defaultProfile.allowedToolIds.length ||
        requiredToolIds.some((toolId) => !defaultProfile.allowedToolIds.includes(toolId)) ||
        hasLegacyWildcardPolicy
      if (changed) {
        await this.saveProfile({
          ...defaultProfile,
          allowedToolIds,
          permissionPolicy: hasLegacyWildcardPolicy
            ? { mode: 'manual', allowedPermissions: [] }
            : defaultProfile.permissionPolicy
        })
      }
    }

    for (const spec of LOCAL_CLI_PROFILE_SPECS) {
      if (spec.id === DEFAULT_PROFILE_ID) continue
      const cliProfile = await this.getProfile(spec.id)
      if (
        cliProfile &&
        cliProfile.permissionPolicy?.mode === 'preauthorized' &&
        cliProfile.permissionPolicy.allowedPermissions.includes('*')
      ) {
        await this.saveProfile({
          ...cliProfile,
          permissionPolicy: { mode: 'manual', allowedPermissions: [] }
        })
      }
    }

    await this.markInterruptedRuns()
  }

  async listProfiles(): Promise<AiAgentProfile[]> {
    await this.syncLocalCliProfiles()
    const rows = await databaseModule
      .getDb()
      .select()
      .from(aiAgentProfiles)
      .orderBy(desc(aiAgentProfiles.updatedAt))
    return rows.map(mapProfile)
  }

  async getProfile(profileId = DEFAULT_PROFILE_ID): Promise<AiAgentProfile | null> {
    const rows = await databaseModule
      .getDb()
      .select()
      .from(aiAgentProfiles)
      .where(eq(aiAgentProfiles.id, profileId))
      .limit(1)
    return rows[0] ? mapProfile(rows[0]) : null
  }

  async saveProfile(profile: AiAgentProfile): Promise<AiAgentProfile> {
    const now = Date.now()
    const normalized: AiAgentProfile = {
      ...profile,
      name: profile.name.trim(),
      description: profile.description.trim(),
      runtimeProvider: resolvePersistedProfileRuntimeProvider(profile.id, profile.runtimeProvider),
      timeoutMs: Math.max(1_000, profile.timeoutMs),
      createdAt: profile.createdAt || now,
      updatedAt: now
    }
    if (!normalized.id || !normalized.name) {
      throw new Error('Profile id and name are required')
    }

    await scheduleDbWrite('ai-orchestrator.profile.save', async () => {
      await databaseModule
        .getDb()
        .insert(aiAgentProfiles)
        .values({
          id: normalized.id,
          name: normalized.name,
          description: normalized.description,
          runtimeProvider: normalized.runtimeProvider,
          enabled: normalized.enabled,
          systemPrompt: normalized.systemPrompt ?? null,
          modelPreference: JSON.stringify(normalized.modelPreference),
          allowedToolIds: JSON.stringify(normalized.allowedToolIds),
          enabledSkillIds: JSON.stringify(normalized.enabledSkillIds),
          permissionPolicy: JSON.stringify(normalized.permissionPolicy),
          timeoutMs: normalized.timeoutMs,
          createdAt: normalized.createdAt,
          updatedAt: normalized.updatedAt
        })
        .onConflictDoUpdate({
          target: aiAgentProfiles.id,
          set: {
            name: normalized.name,
            description: normalized.description,
            runtimeProvider: normalized.runtimeProvider,
            enabled: normalized.enabled,
            systemPrompt: normalized.systemPrompt ?? null,
            modelPreference: JSON.stringify(normalized.modelPreference),
            allowedToolIds: JSON.stringify(normalized.allowedToolIds),
            enabledSkillIds: JSON.stringify(normalized.enabledSkillIds),
            permissionPolicy: JSON.stringify(normalized.permissionPolicy),
            timeoutMs: normalized.timeoutMs,
            updatedAt: normalized.updatedAt
          }
        })
    })
    const externalKind =
      normalized.id !== DEFAULT_PROFILE_ID ? resolveCliProfileKind(normalized.id) : null
    if (externalKind && this.localAiCliPreferences.writeProviderEnabled) {
      await Promise.resolve(
        this.localAiCliPreferences.writeProviderEnabled(
          localAiCliProviderForKind(externalKind),
          normalized.enabled
        )
      ).catch(() => undefined)
    }
    return normalized
  }

  async saveImportScan(scan: AiImportScanResult): Promise<void> {
    await scheduleDbWrite('ai-orchestrator.import.scan', async () => {
      const db = databaseModule.getDb()
      await db.transaction(async (tx) => {
        await tx.insert(aiImportScans).values({
          id: scan.scanId,
          cwd: scan.cwd,
          sources: JSON.stringify(scan.sources),
          candidates: JSON.stringify(scan.candidates),
          createdAt: scan.scannedAt
        })
        if (scan.sources.length > 0) {
          await tx.insert(aiImportSources).values(
            scan.sources.map((source) => ({
              id: `${scan.scanId}:${source.id}`,
              scanId: scan.scanId,
              provider: source.provider,
              label: source.label,
              scope: source.scope,
              rootPath: source.rootPath,
              executablePath: source.executablePath ?? null,
              installed: source.installed,
              fingerprint: source.fingerprint,
              warnings: JSON.stringify(source.warnings),
              scannedAt: source.scannedAt
            }))
          )
        }
      })
    })
  }

  async getImportScan(scanId: string): Promise<AiImportScanResult | null> {
    const rows = await databaseModule
      .getDb()
      .select()
      .from(aiImportScans)
      .where(eq(aiImportScans.id, scanId))
      .limit(1)
    const row = rows[0]
    if (!row) return null
    return {
      scanId: row.id,
      scannedAt: row.createdAt,
      cwd: row.cwd,
      sources: parseJson(row.sources, []),
      candidates: parseJson(row.candidates, [])
    }
  }

  async applyPreparedImportScan(
    scanId: string,
    preparedItems: AiPreparedImportItem[],
    options: AiPreparedImportCommitOptions = {}
  ): Promise<AiImportApplyResult> {
    const scan = await this.getImportScan(scanId)
    if (!scan) throw new Error(`Import scan ${scanId} not found`)
    const candidateById = new Map(scan.candidates.map((candidate) => [candidate.id, candidate]))
    const selectedIds = new Set(preparedItems.map((item) => item.candidate.id))
    if (selectedIds.size !== preparedItems.length)
      throw new Error('Import selection contains duplicate candidates')
    for (const item of preparedItems) {
      const scanned = candidateById.get(item.candidate.id)
      if (!scanned || scanned.fingerprint !== item.candidate.fingerprint)
        throw new Error(`Import candidate ${item.candidate.id} is stale`)
    }

    const db = databaseModule.getDb()
    const revisionId = randomUUID()
    const now = Date.now()
    let changed: AiPreparedImportItem[] = []
    let unchanged: AiPreparedImportItem[] = []
    let currentByCandidate = new Map<string, typeof aiImportItems.$inferSelect>()
    let sourceMissingRows: Array<typeof aiImportItems.$inferSelect> = []

    await scheduleDbWrite(
      'ai-orchestrator.import.apply',
      async () => {
        let restoreSecretRefs: (() => Promise<void>) | undefined
        try {
          await db.transaction(async (tx) => {
            const currentRows = await tx
              .select()
              .from(aiImportItems)
              .where(eq(aiImportItems.current, true))
            currentByCandidate = new Map(currentRows.map((row) => [row.candidateId, row]))
            for (const [candidateId, base] of options.basedOn ?? []) {
              const current = currentByCandidate.get(candidateId)
              const unchangedSinceRead = base
                ? current?.id === base.itemId &&
                  current.updatedAt === base.updatedAt &&
                  current.active === base.active
                : !current
              if (!unchangedSinceRead)
                throw new Error(
                  `Import candidate ${candidateId} changed while it was being imported; try again`
                )
            }
            changed = preparedItems.filter((item) => {
              const current = currentByCandidate.get(item.candidate.id)
              const state = item.secrets.some((secret) => secret.reauthRequired)
                ? 'invalid'
                : 'active'
              return (
                !current ||
                current.fingerprint !== item.candidate.fingerprint ||
                current.targetScope !== item.targetScope ||
                current.workspaceRoot !== (item.workspaceRoot ?? null) ||
                current.alias !== (item.alias ?? null) ||
                current.contentRef !== item.contentRef ||
                current.projection !== serializeJson(item.projection) ||
                current.secrets !== JSON.stringify(item.secrets) ||
                current.state !== state
              )
            })
            unchanged = preparedItems.filter((item) => !changed.includes(item))
            const replacedRows = currentRows.filter(
              (row) =>
                selectedIds.has(row.candidateId) &&
                changed.some((item) => item.candidate.id === row.candidateId)
            )
            sourceMissingRows = currentRows.filter(
              (row) =>
                row.state !== 'source-missing' &&
                candidateById.get(row.candidateId)?.state === 'source-missing'
            )
            const supersededRows = [...replacedRows, ...sourceMissingRows]
            const replacedIds = new Set(supersededRows.map((row) => row.id))
            const aliases = new Map(
              currentRows
                .filter((row) => Boolean(row.alias))
                .map((row) => [
                  `${row.targetScope}:${row.workspaceRoot ?? ''}:${row.kind}:${row.alias}`,
                  row
                ])
            )
            const reservedAliases = new Map<string, string>()
            for (const item of preparedItems) {
              if (!item.alias) continue
              const key = `${item.targetScope}:${item.workspaceRoot ?? ''}:${item.candidate.kind}:${item.alias}`
              const reservedBy = reservedAliases.get(key)
              if (reservedBy && reservedBy !== item.candidate.id)
                throw new Error(`Import alias ${item.alias} is already assigned`)
              reservedAliases.set(key, item.candidate.id)
              const existing = aliases.get(key)
              if (
                existing &&
                existing.candidateId !== item.candidate.id &&
                !replacedIds.has(existing.id)
              )
                throw new Error(`Import alias ${item.alias} is already assigned`)
            }

            const retainedAuthRefs = new Set(
              [
                ...currentRows
                  .filter((row) => !replacedIds.has(row.id))
                  .flatMap((row) => parseJson<Array<{ authRef?: string }>>(row.secrets, [])),
                ...sourceMissingRows.flatMap((row) =>
                  parseJson<Array<{ authRef?: string }>>(row.secrets, [])
                ),
                ...changed.flatMap((item) => item.secrets)
              ]
                .map((secret) => secret.authRef)
                .filter((authRef): authRef is string => Boolean(authRef))
            )
            const authRefsToRemove = replacedRows
              .flatMap((row) => parseJson<Array<{ authRef?: string }>>(row.secrets, []))
              .map((secret) => secret.authRef)
              .filter(
                (authRef): authRef is string =>
                  typeof authRef === 'string' && !retainedAuthRefs.has(authRef)
              )
            restoreSecretRefs = await removeSecureStoreRefs(authRefsToRemove)

            await tx.insert(aiImportRevisions).values({
              id: revisionId,
              scanId,
              importedCount: changed.length,
              unchangedCount: unchanged.length,
              removedCount: sourceMissingRows.length,
              createdAt: now
            })
            if (supersededRows.length > 0) {
              await tx
                .update(aiImportItems)
                .set({ current: false, updatedAt: now })
                .where(
                  inArray(
                    aiImportItems.id,
                    supersededRows.map((row) => row.id)
                  )
                )
            }
            if (changed.length > 0) {
              await tx.insert(aiImportItems).values(
                changed.map((item) => {
                  const candidate = item.candidate
                  const current = currentByCandidate.get(candidate.id)
                  return {
                    id: `${candidate.id}:${revisionId}`,
                    candidateId: candidate.id,
                    sourceId: candidate.sourceId,
                    provider: candidate.provider,
                    scope: candidate.scope,
                    targetScope: item.targetScope,
                    workspaceRoot: item.workspaceRoot ?? null,
                    kind: candidate.kind,
                    name: candidate.name,
                    alias: item.alias ?? null,
                    sourceKey: candidate.sourceKey,
                    path: candidate.path,
                    fingerprint: candidate.fingerprint,
                    snapshot: JSON.stringify(candidate),
                    contentRef: item.contentRef,
                    projection: JSON.stringify(item.projection),
                    secrets: JSON.stringify(item.secrets),
                    state: item.secrets.some((secret) => secret.reauthRequired)
                      ? 'invalid'
                      : 'active',
                    revisionId,
                    current: true,
                    active: options.activate?.has(candidate.id) ? true : (current?.active ?? true),
                    createdAt: now,
                    updatedAt: now
                  }
                })
              )
            }
            // Nothing to re-import, but the pick still turns a server on: the item has to run.
            const switchedOn = unchanged.flatMap((item) => {
              const row = currentByCandidate.get(item.candidate.id)
              return row && !row.active && options.activate?.has(row.candidateId) ? [row.id] : []
            })
            if (switchedOn.length > 0) {
              await tx
                .update(aiImportItems)
                .set({ active: true, updatedAt: now })
                .where(inArray(aiImportItems.id, switchedOn))
            }
            if (sourceMissingRows.length > 0) {
              await tx.insert(aiImportItems).values(
                sourceMissingRows.map((row) => {
                  const candidate = candidateById.get(row.candidateId)!
                  return {
                    id: `${row.candidateId}:${revisionId}`,
                    candidateId: row.candidateId,
                    sourceId: candidate.sourceId,
                    provider: candidate.provider,
                    scope: candidate.scope,
                    targetScope: row.targetScope,
                    workspaceRoot: row.workspaceRoot,
                    kind: candidate.kind,
                    name: candidate.name,
                    alias: row.alias,
                    sourceKey: candidate.sourceKey,
                    path: candidate.path,
                    fingerprint: candidate.fingerprint,
                    snapshot: JSON.stringify(candidate),
                    contentRef: row.contentRef,
                    projection: row.projection,
                    secrets: row.secrets,
                    state: 'source-missing' as const,
                    revisionId,
                    current: true,
                    active: row.active,
                    createdAt: now,
                    updatedAt: now
                  }
                })
              )
            }
            for (const item of changed) {
              if (item.candidate.kind !== 'agent') continue
              const profileId =
                typeof item.projection.profileId === 'string' ? item.projection.profileId : null
              if (!profileId) continue
              await tx
                .insert(aiAgentProfiles)
                .values({
                  id: profileId,
                  name: item.alias || item.candidate.name,
                  description:
                    typeof item.projection.description === 'string'
                      ? item.projection.description
                      : '',
                  runtimeProvider: 'pi-core',
                  enabled: currentByCandidate.get(item.candidate.id)?.active ?? true,
                  systemPrompt:
                    typeof item.projection.instructions === 'string'
                      ? item.projection.instructions
                      : null,
                  modelPreference: '[]',
                  allowedToolIds: '[]',
                  enabledSkillIds: '[]',
                  permissionPolicy: JSON.stringify({ mode: 'manual', allowedPermissions: [] }),
                  timeoutMs: DEFAULT_TIMEOUT_MS,
                  createdAt: now,
                  updatedAt: now
                })
                .onConflictDoUpdate({
                  target: aiAgentProfiles.id,
                  set: {
                    name: item.alias || item.candidate.name,
                    description:
                      typeof item.projection.description === 'string'
                        ? item.projection.description
                        : '',
                    systemPrompt:
                      typeof item.projection.instructions === 'string'
                        ? item.projection.instructions
                        : null,
                    updatedAt: now
                  }
                })
            }
          })
        } catch (error) {
          if (restoreSecretRefs) await restoreSecretRefs()
          throw error
        }
      },
      { priority: 'interactive' }
    )

    return {
      revisionId,
      imported: changed.length,
      unchanged: unchanged.length,
      removed: sourceMissingRows.length,
      items: [
        ...changed.map((item) => ({
          candidateId: item.candidate.id,
          status: item.secrets.some((secret) => secret.reauthRequired)
            ? ('reauth-required' as const)
            : ('imported' as const),
          itemId: `${item.candidate.id}:${revisionId}`
        })),
        ...unchanged.map((item) => ({
          candidateId: item.candidate.id,
          status: 'unchanged' as const,
          itemId: currentByCandidate.get(item.candidate.id)?.id
        }))
      ]
    }
  }

  async listImportedItems(includeSuperseded = false): Promise<AiImportedConfigItem[]> {
    const query = databaseModule.getDb().select().from(aiImportItems)
    const rows = includeSuperseded
      ? await query.orderBy(desc(aiImportItems.updatedAt))
      : await query.where(eq(aiImportItems.current, true)).orderBy(desc(aiImportItems.updatedAt))
    return rows.map(mapImportedItem)
  }

  async getImportedItem(itemId: string): Promise<AiImportedConfigItem | null> {
    const rows = await databaseModule
      .getDb()
      .select()
      .from(aiImportItems)
      .where(and(eq(aiImportItems.id, itemId), eq(aiImportItems.current, true)))
      .limit(1)
    return rows[0] ? mapImportedItem(rows[0]) : null
  }

  async setImportedItemActive(itemId: string, active: boolean): Promise<AiImportedConfigItem> {
    await scheduleDbWrite('ai-import.item.toggle', async () => {
      await databaseModule
        .getDb()
        .update(aiImportItems)
        .set({ active, updatedAt: Date.now() })
        .where(and(eq(aiImportItems.id, itemId), eq(aiImportItems.current, true)))
    })
    const item = await this.getImportedItem(itemId)
    if (!item) throw new Error(`Imported item ${itemId} not found`)
    return item
  }

  /**
   * Switches one server of an imported MCP item on or off, in one write.
   *
   * The per-server switch is the profile's `enabled`, which every consumer of a projection already
   * honours; the item switch keeps meaning "some server of this file runs". So switching a server on
   * in an item that was off as a whole turns the item on with that server alone — its neighbours do
   * not start because the user picked one of them — and switching the last running server off turns
   * the item off. Neighbours of an item that was already on are left exactly as they were. A server
   * whose credentials have to be re-entered cannot be switched on: it has nothing to run with.
   */
  async setImportedMcpProfileEnabled(
    itemId: string,
    profileId: string,
    enabled: boolean
  ): Promise<AiImportedConfigItem> {
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    const db = databaseModule.getDb()
    await scheduleDbWrite('ai-import.item.mcp-profile-toggle', async () => {
      await db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(aiImportItems)
          .where(and(eq(aiImportItems.id, itemId), eq(aiImportItems.current, true)))
          .limit(1)
        const row = rows[0]
        if (!row || row.kind !== 'mcp') throw new Error(`Imported MCP item ${itemId} not found`)
        const projection = parseJson<unknown>(row.projection, null)
        const profiles =
          isRecord(projection) && Array.isArray(projection.mcpProfiles)
            ? (projection.mcpProfiles as unknown[])
            : []
        const target = profiles.find((profile) => isRecord(profile) && profile.id === profileId)
        if (!isRecord(projection) || !isRecord(target))
          throw new Error(`Imported MCP item ${itemId} has no server ${profileId}`)
        if (enabled && isRecord(target.metadata) && target.metadata.reauthRequired === true)
          throw new Error(`MCP server ${profileId} needs its credentials re-entered before it runs`)

        const nextProfiles = profiles.map((profile) => {
          if (!isRecord(profile)) return profile
          if (profile.id === profileId) return { ...profile, enabled }
          return enabled && !row.active ? { ...profile, enabled: false } : profile
        })
        const active = enabled
          ? true
          : row.active &&
            nextProfiles.some((profile) => isRecord(profile) && profile.enabled !== false)
        await tx
          .update(aiImportItems)
          .set({
            projection: JSON.stringify({ ...projection, mcpProfiles: nextProfiles }),
            active,
            updatedAt: Date.now()
          })
          .where(and(eq(aiImportItems.id, itemId), eq(aiImportItems.current, true)))
      })
    })
    const item = await this.getImportedItem(itemId)
    if (!item) throw new Error(`Imported item ${itemId} not found`)
    return item
  }

  /**
   * Writes a hand-entered item into the imported-item table, so enable/disable,
   * delete, and the runtime's MCP reconcile pass treat it exactly like an
   * imported one. Secret values are the caller's job; what lands here is the
   * descriptor list, and any reference this write orphans is dropped from the
   * secure store.
   */
  async upsertManualImportedItem(input: ManualImportedItemInput): Promise<AiImportedConfigItem> {
    const name = input.name.trim()
    if (!input.itemId || !name) throw new Error('Manual item id and name are required')
    const db = databaseModule.getDb()
    const now = Date.now()

    await scheduleDbWrite(
      'ai-import.item.upsert-manual',
      async () => {
        let restoreSecretRefs: (() => Promise<void>) | undefined
        try {
          await db.transaction(async (tx) => {
            const rows = await tx
              .select()
              .from(aiImportItems)
              .where(eq(aiImportItems.current, true))
            const existing = rows.find((row) => row.id === input.itemId)
            if (existing && existing.provider !== MANUAL_ORIGIN_ID)
              throw new Error(`Imported item ${input.itemId} was not created by hand`)

            const retainedAuthRefs = new Set(
              [
                ...rows
                  .filter((row) => row.id !== input.itemId)
                  .flatMap((row) => parseJson<AiImportSecretDescriptor[]>(row.secrets, [])),
                ...input.secrets
              ]
                .map((secret) => secret.authRef)
                .filter((authRef): authRef is string => Boolean(authRef))
            )
            const authRefsToRemove = parseJson<AiImportSecretDescriptor[]>(existing?.secrets, [])
              .map((secret) => secret.authRef)
              .filter(
                (authRef): authRef is string =>
                  typeof authRef === 'string' && !retainedAuthRefs.has(authRef)
              )
            restoreSecretRefs = await removeSecureStoreRefs(authRefsToRemove)

            await tx
              .insert(aiImportScans)
              .values({
                id: MANUAL_SCAN_ID,
                cwd: '',
                sources: '[]',
                candidates: '[]',
                createdAt: now
              })
              .onConflictDoNothing()
            await tx
              .insert(aiImportRevisions)
              .values({
                id: MANUAL_REVISION_ID,
                scanId: MANUAL_SCAN_ID,
                importedCount: 0,
                unchangedCount: 0,
                removedCount: 0,
                createdAt: now
              })
              .onConflictDoNothing()
            await tx
              .insert(aiImportItems)
              .values({
                id: input.itemId,
                candidateId: input.itemId,
                sourceId: MANUAL_ORIGIN_ID,
                provider: MANUAL_ORIGIN_ID,
                scope: 'user',
                targetScope: 'global',
                workspaceRoot: null,
                kind: input.kind,
                name,
                alias: null,
                sourceKey: input.itemId,
                path: '',
                fingerprint: input.fingerprint,
                snapshot: JSON.stringify(input.snapshot),
                contentRef: null,
                projection: JSON.stringify(input.projection),
                secrets: JSON.stringify(input.secrets),
                state: 'active',
                revisionId: MANUAL_REVISION_ID,
                current: true,
                active: existing?.active ?? true,
                createdAt: existing?.createdAt ?? now,
                updatedAt: now
              })
              .onConflictDoUpdate({
                target: aiImportItems.id,
                set: {
                  name,
                  fingerprint: input.fingerprint,
                  snapshot: JSON.stringify(input.snapshot),
                  projection: JSON.stringify(input.projection),
                  secrets: JSON.stringify(input.secrets),
                  state: 'active',
                  current: true,
                  updatedAt: now
                }
              })
          })
        } catch (error) {
          if (restoreSecretRefs) await restoreSecretRefs()
          throw error
        }
      },
      { priority: 'interactive' }
    )

    const item = await this.getImportedItem(input.itemId)
    if (!item) throw new Error(`Manual item ${input.itemId} was not persisted`)
    return item
  }

  async cloneImportedItem(itemId: string, alias?: string): Promise<AiImportedConfigItem> {
    const db = databaseModule.getDb()
    const rows = await db
      .select()
      .from(aiImportItems)
      .where(and(eq(aiImportItems.id, itemId), eq(aiImportItems.current, true)))
      .limit(1)
    const source = rows[0]
    if (!source) throw new Error(`Imported item ${itemId} not found`)
    const now = Date.now()
    const localSuffix = randomUUID()
    const cloneId = `local:${localSuffix}`
    const sourceProjection = parseJson<Record<string, unknown>>(source.projection, {})
    const sourceProfileId =
      typeof sourceProjection.profileId === 'string' ? sourceProjection.profileId : undefined
    const cloneProfileId =
      source.kind === 'agent' && sourceProfileId ? `import.local.${localSuffix}` : undefined
    const sourceAgentProfile = sourceProfileId ? await this.getProfile(sourceProfileId) : null
    const sourceMcpProfiles = Array.isArray(sourceProjection.mcpProfiles)
      ? sourceProjection.mcpProfiles
      : []
    const localMcpProfiles = sourceMcpProfiles.map((profile, index) => {
      if (!profile || typeof profile !== 'object') return profile
      return {
        ...(profile as Record<string, unknown>),
        id: `import.local.${localSuffix}.${index}`
      }
    })
    const projection = {
      ...sourceProjection,
      ...(cloneProfileId ? { profileId: cloneProfileId } : {}),
      ...(sourceMcpProfiles.length > 0 ? { mcpProfiles: localMcpProfiles } : {}),
      localCopyOf: source.id
    }
    const requestedAlias = alias?.trim()
    const baseAlias = requestedAlias || `${source.alias || source.name} (Local)`
    let cloneAlias = ''
    await scheduleDbWrite('ai-import.item.clone', async () => {
      await db.transaction(async (tx) => {
        const currentSource = await tx
          .select({ id: aiImportItems.id })
          .from(aiImportItems)
          .where(and(eq(aiImportItems.id, itemId), eq(aiImportItems.current, true)))
          .limit(1)
        if (!currentSource[0]) throw new Error(`Imported item ${itemId} is no longer current`)
        const existingAliases = new Set(
          (await tx.select().from(aiImportItems).where(eq(aiImportItems.current, true)))
            .filter(
              (item) =>
                item.targetScope === source.targetScope &&
                (item.workspaceRoot ?? '') === (source.workspaceRoot ?? '') &&
                item.kind === source.kind
            )
            .map((item) => item.alias)
            .filter((value): value is string => Boolean(value))
        )
        if (requestedAlias && existingAliases.has(requestedAlias))
          throw new Error(`Import alias ${requestedAlias} is already assigned`)
        cloneAlias = baseAlias
        for (let suffix = 2; existingAliases.has(cloneAlias); suffix += 1)
          cloneAlias = `${baseAlias} ${suffix}`
        await tx.insert(aiImportItems).values({
          id: cloneId,
          candidateId: cloneId,
          sourceId: `${source.sourceId}:local`,
          provider: source.provider,
          scope: source.scope,
          targetScope: source.targetScope,
          workspaceRoot: source.workspaceRoot,
          kind: source.kind,
          name: source.name,
          alias: cloneAlias,
          sourceKey: cloneId,
          path: source.path,
          fingerprint: source.fingerprint,
          snapshot: JSON.stringify({ localCopyOf: source.id }),
          contentRef: source.contentRef,
          projection: JSON.stringify(projection),
          secrets: source.secrets,
          state: source.state,
          revisionId: source.revisionId,
          current: true,
          active: true,
          createdAt: now,
          updatedAt: now
        })
        if (cloneProfileId && sourceAgentProfile) {
          await tx.insert(aiAgentProfiles).values({
            id: cloneProfileId,
            name: cloneAlias,
            description: sourceAgentProfile.description,
            runtimeProvider: resolvePersistedProfileRuntimeProvider(
              cloneProfileId,
              sourceAgentProfile.runtimeProvider
            ),
            enabled: true,
            systemPrompt: sourceAgentProfile.systemPrompt ?? null,
            modelPreference: JSON.stringify(sourceAgentProfile.modelPreference),
            allowedToolIds: JSON.stringify(sourceAgentProfile.allowedToolIds),
            enabledSkillIds: JSON.stringify(sourceAgentProfile.enabledSkillIds),
            permissionPolicy: JSON.stringify(sourceAgentProfile.permissionPolicy),
            timeoutMs: sourceAgentProfile.timeoutMs,
            createdAt: now,
            updatedAt: now
          })
        }
      })
    })
    return (await this.getImportedItem(cloneId))!
  }

  async deleteImportedItem(itemId: string): Promise<boolean> {
    const db = databaseModule.getDb()
    let deleted = false
    await scheduleDbWrite('ai-import.item.delete', async () => {
      let restoreSecretRefs: (() => Promise<void>) | undefined
      try {
        await db.transaction(async (tx) => {
          const rows = await tx.select().from(aiImportItems).where(eq(aiImportItems.current, true))
          const existing = rows.find((row) => row.id === itemId)
          if (!existing) return
          const remainingAuthRefs = new Set(
            rows
              .filter((row) => row.id !== itemId)
              .flatMap((row) => parseJson<Array<{ authRef?: string }>>(row.secrets, []))
              .map((secret) => secret.authRef)
              .filter((authRef): authRef is string => Boolean(authRef))
          )
          const authRefsToRemove = parseJson<Array<{ authRef?: string }>>(existing.secrets, [])
            .map((secret) => secret.authRef)
            .filter(
              (authRef): authRef is string =>
                typeof authRef === 'string' && !remainingAuthRefs.has(authRef)
            )
          restoreSecretRefs = await removeSecureStoreRefs(authRefsToRemove)
          await tx
            .delete(aiImportItems)
            .where(and(eq(aiImportItems.id, itemId), eq(aiImportItems.current, true)))
          deleted = true
        })
      } catch (error) {
        if (restoreSecretRefs) await restoreSecretRefs()
        throw error
      }
    })
    return deleted
  }

  async listActiveImportCandidates(sourceIds: string[]): Promise<AiImportCandidate[]> {
    if (sourceIds.length === 0) return []
    const rows = await databaseModule
      .getDb()
      .select({ snapshot: aiImportItems.snapshot, state: aiImportItems.state })
      .from(aiImportItems)
      .where(
        and(
          inArray(aiImportItems.sourceId, sourceIds),
          eq(aiImportItems.current, true),
          eq(aiImportItems.active, true)
        )
      )
    return rows.map((row) => ({
      ...parseJson<AiImportCandidate>(row.snapshot, {} as AiImportCandidate),
      ...(row.state === 'invalid' ? { state: 'invalid' as const } : {})
    }))
  }

  async createOrchestratorRun(run: AiOrchestratorRunRecord): Promise<void> {
    await scheduleDbWrite(
      'ai-orchestrator.run.create',
      async () => {
        await databaseModule
          .getDb()
          .insert(aiOrchestratorRuns)
          .values({
            id: run.id,
            automationId: run.automationId ?? null,
            sessionId: run.sessionId,
            objective: run.objective,
            profileId: run.profileId,
            runtimeProvider: run.runtimeProvider,
            cwd: run.cwd,
            status: run.status,
            output: run.output ?? null,
            error: run.error ?? null,
            usage: serializeJson(run.usage),
            metadata: serializeJson(run.metadata),
            parentRunId: run.parentRunId ?? null,
            delegationPlan: serializeJson(run.delegationPlan),
            approvalReason: run.approvalReason ?? null,
            createdAt: run.createdAt,
            startedAt: run.startedAt ?? null,
            completedAt: run.completedAt ?? null,
            updatedAt: run.updatedAt
          })
      },
      { priority: 'interactive' }
    )
    this.eventSeq.set(run.id, 0)
  }

  async updateOrchestratorRun(
    runId: string,
    patch: Partial<Omit<AiOrchestratorRunRecord, 'id' | 'createdAt'>>
  ): Promise<void> {
    const now = Date.now()
    await scheduleDbWrite(
      'ai-orchestrator.run.update',
      async () => {
        await databaseModule
          .getDb()
          .update(aiOrchestratorRuns)
          .set({
            ...(patch.automationId !== undefined ? { automationId: patch.automationId } : {}),
            ...(patch.sessionId !== undefined ? { sessionId: patch.sessionId } : {}),
            ...(patch.objective !== undefined ? { objective: patch.objective } : {}),
            ...(patch.profileId !== undefined ? { profileId: patch.profileId } : {}),
            ...(patch.runtimeProvider !== undefined
              ? { runtimeProvider: patch.runtimeProvider }
              : {}),
            ...(patch.cwd !== undefined ? { cwd: patch.cwd } : {}),
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.output !== undefined ? { output: patch.output } : {}),
            ...(patch.error !== undefined ? { error: patch.error } : {}),
            ...(patch.usage !== undefined ? { usage: JSON.stringify(patch.usage) } : {}),
            ...(patch.metadata !== undefined ? { metadata: JSON.stringify(patch.metadata) } : {}),
            ...(patch.parentRunId !== undefined ? { parentRunId: patch.parentRunId } : {}),
            ...(patch.delegationPlan !== undefined
              ? { delegationPlan: JSON.stringify(patch.delegationPlan) }
              : {}),
            ...(patch.approvalReason !== undefined ? { approvalReason: patch.approvalReason } : {}),
            ...(patch.startedAt !== undefined ? { startedAt: patch.startedAt } : {}),
            ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
            updatedAt: now
          })
          .where(eq(aiOrchestratorRuns.id, runId))
      },
      { priority: 'interactive' }
    )
  }

  /** Appends an opaque encrypted record with a sequence assigned by the sole writer. */
  async appendRunMessage(runId: string, envelope: string): Promise<number> {
    return await scheduleDbWrite(
      'ai-orchestrator.run-message.append',
      async () => {
        const rows = await databaseModule
          .getDb()
          .insert(aiOrchestratorRunMessages)
          .values({
            runId,
            seq: sql<number>`(SELECT COALESCE(MAX(seq), 0) + 1 FROM ai_orchestrator_run_messages WHERE run_id = ${runId})`,
            envelope,
            createdAt: Date.now()
          })
          .returning({ seq: aiOrchestratorRunMessages.seq })
        return rows[0].seq
      },
      { priority: 'interactive' }
    )
  }

  async listRunMessages(runId: string): Promise<Array<{ seq: number; envelope: string }>> {
    return await databaseModule
      .getDb()
      .select({ seq: aiOrchestratorRunMessages.seq, envelope: aiOrchestratorRunMessages.envelope })
      .from(aiOrchestratorRunMessages)
      .where(eq(aiOrchestratorRunMessages.runId, runId))
      .orderBy(asc(aiOrchestratorRunMessages.seq))
  }

  async deleteRunMessages(runId: string): Promise<void> {
    await scheduleDbWrite(
      'ai-orchestrator.run-message.delete',
      async () => {
        await databaseModule
          .getDb()
          .delete(aiOrchestratorRunMessages)
          .where(eq(aiOrchestratorRunMessages.runId, runId))
      },
      { priority: 'interactive' }
    )
  }

  async truncateRunMessages(runId: string, keepCount: number): Promise<void> {
    await scheduleDbWrite(
      'ai-orchestrator.run-message.truncate',
      async () => {
        await databaseModule
          .getDb()
          .delete(aiOrchestratorRunMessages)
          .where(
            and(
              eq(aiOrchestratorRunMessages.runId, runId),
              gt(aiOrchestratorRunMessages.seq, keepCount)
            )
          )
      },
      { priority: 'interactive' }
    )
  }

  async appendOrchestratorEvent(
    runId: string,
    type: string,
    payload?: Record<string, unknown>,
    level: AiOrchestratorEvent['level'] = 'info'
  ): Promise<AiOrchestratorEvent> {
    let event: AiOrchestratorEvent | undefined
    await scheduleDbWrite('ai-orchestrator.event.append', async () => {
      let previousSeq = this.eventSeq.get(runId)
      if (previousSeq === undefined) {
        const rows = await databaseModule
          .getDb()
          .select({ seq: aiOrchestratorEvents.seq })
          .from(aiOrchestratorEvents)
          .where(eq(aiOrchestratorEvents.runId, runId))
          .orderBy(desc(aiOrchestratorEvents.seq))
          .limit(1)
        previousSeq = rows[0]?.seq ?? 0
      }
      const seq = previousSeq + 1
      this.eventSeq.set(runId, seq)
      event = {
        id: randomUUID(),
        runId,
        seq,
        type,
        level,
        payload,
        createdAt: Date.now()
      }
      await databaseModule
        .getDb()
        .insert(aiOrchestratorEvents)
        .values({
          ...event,
          payload: serializeJson(event.payload)
        })
      if (['run.completed', 'run.failed', 'run.cancelled', 'run.interrupted'].includes(type))
        this.eventSeq.delete(runId)
    })
    return event!
  }

  async listOrchestratorRuns(
    options: AiOrchestratorRunListRequest = {}
  ): Promise<AiOrchestratorRunRecord[]> {
    const db = databaseModule.getDb()
    const query = db.select().from(aiOrchestratorRuns)
    const rows = options.status
      ? await query
          .where(eq(aiOrchestratorRuns.status, options.status))
          .orderBy(desc(aiOrchestratorRuns.createdAt))
          .limit(normalizeLimit(options.limit))
      : await query.orderBy(desc(aiOrchestratorRuns.createdAt)).limit(normalizeLimit(options.limit))
    return rows.map(mapOrchestratorRun)
  }

  async listSessionHistory(
    sessionId: string,
    excludeRunId?: string,
    limit = 50
  ): Promise<AiSessionHistoryMessage[]> {
    const normalizedLimit = normalizeLimit(limit)
    const fetchLimit = Math.max(100, normalizedLimit)
    const conditions = [
      eq(aiOrchestratorRuns.sessionId, sessionId),
      eq(aiOrchestratorRuns.status, 'completed'),
      isNotNull(aiOrchestratorRuns.output),
      ne(aiOrchestratorRuns.output, '')
    ]
    if (excludeRunId) {
      conditions.push(ne(aiOrchestratorRuns.id, excludeRunId))
    }
    const rows = await databaseModule
      .getDb()
      .select()
      .from(aiOrchestratorRuns)
      .where(and(...conditions))
      .orderBy(desc(aiOrchestratorRuns.createdAt), desc(aiOrchestratorRuns.id))
      .limit(fetchLimit)
    const messages: AiSessionHistoryMessage[] = []
    for (const row of rows.reverse()) {
      if (row.id === excludeRunId || !row.output) continue
      messages.push(
        { role: 'user', text: row.objective, createdAt: row.createdAt },
        {
          role: 'assistant',
          text: row.output,
          createdAt: row.completedAt ?? row.updatedAt,
          ...(row.profileId ? { profileId: row.profileId } : {})
        }
      )
    }
    return messages.slice(-normalizedLimit)
  }

  async getOrchestratorRun(runId: string): Promise<AiOrchestratorRunRecord | null> {
    const rows = await databaseModule
      .getDb()
      .select()
      .from(aiOrchestratorRuns)
      .where(eq(aiOrchestratorRuns.id, runId))
      .limit(1)
    return rows[0] ? mapOrchestratorRun(rows[0]) : null
  }

  async getOrchestratorRunPrivacySnapshot(
    runId: string
  ): Promise<AiOrchestratorRunPrivacySnapshot | null> {
    const state = await readOrchestratorRunPrivacyState(this.privacyDependencies.getDb(), runId)
    if (!state) return null
    return {
      runId: state.id,
      status: state.status as AiOrchestratorRunStatus,
      revision: createOrchestratorRunPrivacyRevision(state),
      eventCount: state.eventCount
    }
  }

  async deleteOrchestratorRunForPrivacy(
    runId: string,
    expectedRevision: string
  ): Promise<AiOrchestratorRunPrivacyDeleteResult> {
    const result = await this.privacyDependencies.scheduleWrite(
      'ai-orchestrator.run.privacy-delete',
      async () => {
        return await this.privacyDependencies.getDb().transaction(async (tx) => {
          const state = await readOrchestratorRunPrivacyState(tx, runId)
          if (!state) return { disposition: 'not-found' as const, deletedEventCount: 0 }
          if (!isTerminalOrchestratorRunStatus(state.status)) {
            return { disposition: 'protected' as const, deletedEventCount: 0 }
          }
          if (createOrchestratorRunPrivacyRevision(state) !== expectedRevision) {
            return { disposition: 'stale' as const, deletedEventCount: 0 }
          }

          await tx
            .update(aiOrchestratorRuns)
            .set({ parentRunId: null })
            .where(eq(aiOrchestratorRuns.parentRunId, runId))
          await tx
            .update(aiAutomationRuns)
            .set({ orchestratorRunId: null })
            .where(eq(aiAutomationRuns.orchestratorRunId, runId))
          const deletedRows = await tx
            .delete(aiOrchestratorRuns)
            .where(eq(aiOrchestratorRuns.id, runId))
            .returning({ runId: aiOrchestratorRuns.id })
          if (deletedRows.length === 0) {
            return { disposition: 'not-found' as const, deletedEventCount: 0 }
          }
          return { disposition: 'deleted' as const, deletedEventCount: state.eventCount }
        })
      },
      { priority: 'interactive' }
    )
    if (result.disposition === 'deleted') this.eventSeq.delete(runId)
    return result
  }

  async listOrchestratorRunRetentionCandidates(
    cutoffMs: number,
    cursor: AiOrchestratorRunRetentionCursor | undefined,
    limit: number
  ): Promise<AiOrchestratorRunRetentionPage> {
    const { candidates, hasMore } = await queryOrchestratorRunRetentionCandidates(
      this.privacyDependencies.getDb(),
      cutoffMs,
      cursor,
      limit
    )
    const last = candidates.at(-1)
    return {
      candidates,
      ...(last ? { cursor: { updatedAt: last.updatedAt, runId: last.runId } } : {}),
      hasMore
    }
  }

  async getOrchestratorRunRetentionSummary(
    cutoffMs: number,
    limit: number
  ): Promise<AiOrchestratorRunRetentionSummary> {
    const db = this.privacyDependencies.getDb()
    const [{ candidates, hasMore }, protectedRows] = await Promise.all([
      queryOrchestratorRunRetentionCandidates(db, cutoffMs, undefined, limit),
      db.all<{ protectedRunCount: number }>(sql`
        SELECT COUNT(*) AS "protectedRunCount"
        FROM ai_orchestrator_runs r
        WHERE r.updated_at < ${cutoffMs}
          AND (
            r.status NOT IN ('completed', 'failed', 'cancelled', 'interrupted')
            OR EXISTS (
              SELECT 1
              FROM ai_orchestrator_events fresh_event
              WHERE fresh_event.run_id = r.id
                AND fresh_event.created_at >= ${cutoffMs}
            )
          )
      `)
    ])
    return {
      eligibleRunCount: candidates.length,
      eligibleByteCount: candidates.reduce((total, candidate) => total + candidate.byteCount, 0),
      protectedRunCount: Math.max(0, Number(protectedRows[0]?.protectedRunCount ?? 0)),
      bounded: hasMore
    }
  }

  async deleteOrchestratorRunsForRetention(
    runIds: readonly string[],
    cutoffMs: number
  ): Promise<AiOrchestratorRunRetentionDeleteResult> {
    const uniqueRunIds = [...new Set(runIds.filter(Boolean))].slice(0, MAX_RETENTION_PAGE_SIZE)
    if (uniqueRunIds.length === 0) {
      return {
        deletedRunIds: [],
        deletedEventCountByRunId: {},
        deletedEventCount: 0
      }
    }

    const result = await this.privacyDependencies.scheduleWrite(
      'ai-orchestrator.run.retention-delete',
      async () => {
        return await this.privacyDependencies.getDb().transaction(async (tx) => {
          const freshEvent = tx
            .select({ present: sql<number>`1` })
            .from(aiOrchestratorEvents)
            .where(
              and(
                eq(aiOrchestratorEvents.runId, aiOrchestratorRuns.id),
                gte(aiOrchestratorEvents.createdAt, cutoffMs)
              )
            )
          const eligibleRows = await tx
            .select({ runId: aiOrchestratorRuns.id })
            .from(aiOrchestratorRuns)
            .where(
              and(
                inArray(aiOrchestratorRuns.id, uniqueRunIds),
                inArray(aiOrchestratorRuns.status, TERMINAL_ORCHESTRATOR_RUN_STATUSES),
                lt(aiOrchestratorRuns.updatedAt, cutoffMs),
                notExists(freshEvent)
              )
            )
          const eligibleSet = new Set(eligibleRows.map((row) => row.runId))
          const eligibleRunIds = uniqueRunIds.filter((runId) => eligibleSet.has(runId))
          if (eligibleRunIds.length === 0) {
            return {
              deletedRunIds: [],
              deletedEventCountByRunId: {},
              deletedEventCount: 0
            }
          }

          const eventCountRows = await tx
            .select({
              runId: aiOrchestratorEvents.runId,
              eventCount: sql<number>`COUNT(*)`
            })
            .from(aiOrchestratorEvents)
            .where(inArray(aiOrchestratorEvents.runId, eligibleRunIds))
            .groupBy(aiOrchestratorEvents.runId)
          const eventCountByRunId = new Map(
            eventCountRows.map((row) => [row.runId, Math.max(0, Number(row.eventCount))])
          )

          await tx
            .update(aiOrchestratorRuns)
            .set({ parentRunId: null })
            .where(inArray(aiOrchestratorRuns.parentRunId, eligibleRunIds))
          await tx
            .update(aiAutomationRuns)
            .set({ orchestratorRunId: null })
            .where(inArray(aiAutomationRuns.orchestratorRunId, eligibleRunIds))
          const deletedRows = await tx
            .delete(aiOrchestratorRuns)
            .where(inArray(aiOrchestratorRuns.id, eligibleRunIds))
            .returning({ runId: aiOrchestratorRuns.id })
          const deletedSet = new Set(deletedRows.map((row) => row.runId))
          const deletedRunIds = eligibleRunIds.filter((runId) => deletedSet.has(runId))
          const deletedEventCountByRunId = Object.fromEntries(
            deletedRunIds.map((runId) => [runId, eventCountByRunId.get(runId) ?? 0])
          )
          return {
            deletedRunIds,
            deletedEventCountByRunId,
            deletedEventCount: Object.values(deletedEventCountByRunId).reduce(
              (total, count) => total + count,
              0
            )
          }
        })
      },
      { priority: 'background' }
    )
    for (const runId of result.deletedRunIds) this.eventSeq.delete(runId)
    return result
  }

  async saveAutomation(definition: AiAutomationDefinition): Promise<AiAutomationDefinition> {
    const now = Date.now()
    const normalized: AiAutomationDefinition = {
      ...definition,
      name: definition.name.trim(),
      objective: definition.objective.trim(),
      description: definition.description.trim(),
      policy: normalizeAutomationPolicy(definition, definition.policy),
      createdAt: definition.createdAt || now,
      updatedAt: now
    }
    if (!normalized.id || !normalized.name || !normalized.objective) {
      throw new Error('Automation id, name, and objective are required')
    }

    await scheduleDbWrite('ai-orchestrator.automation.save', async () => {
      await databaseModule
        .getDb()
        .insert(aiAutomations)
        .values({
          id: normalized.id,
          name: normalized.name,
          description: normalized.description,
          enabled: normalized.enabled,
          objective: normalized.objective,
          input: serializeJson(normalized.input),
          profileId: normalized.profileId,
          trigger: JSON.stringify(normalized.trigger),
          approvalMode: normalized.approvalMode,
          cwd: normalized.cwd ?? null,
          timeoutMs: normalized.timeoutMs ?? null,
          metadata: serializeJson(normalized.metadata),
          policy: JSON.stringify(normalized.policy),
          createdAt: normalized.createdAt,
          updatedAt: normalized.updatedAt
        })
        .onConflictDoUpdate({
          target: aiAutomations.id,
          set: {
            name: normalized.name,
            description: normalized.description,
            enabled: normalized.enabled,
            objective: normalized.objective,
            input: serializeJson(normalized.input),
            profileId: normalized.profileId,
            trigger: JSON.stringify(normalized.trigger),
            approvalMode: normalized.approvalMode,
            cwd: normalized.cwd ?? null,
            timeoutMs: normalized.timeoutMs ?? null,
            metadata: serializeJson(normalized.metadata),
            policy: JSON.stringify(normalized.policy),
            updatedAt: normalized.updatedAt
          }
        })
    })
    return normalized
  }

  async listAutomations(): Promise<AiAutomationDefinition[]> {
    const rows = await databaseModule
      .getDb()
      .select()
      .from(aiAutomations)
      .orderBy(desc(aiAutomations.updatedAt))
    return rows.map(mapAutomation)
  }

  async getAutomation(automationId: string): Promise<AiAutomationDefinition | null> {
    const rows = await databaseModule
      .getDb()
      .select()
      .from(aiAutomations)
      .where(eq(aiAutomations.id, automationId))
      .limit(1)
    return rows[0] ? mapAutomation(rows[0]) : null
  }

  async deleteAutomation(automationId: string): Promise<boolean> {
    const rows = await databaseModule
      .getDb()
      .select({ id: aiAutomations.id })
      .from(aiAutomations)
      .where(eq(aiAutomations.id, automationId))
      .limit(1)
    if (rows.length === 0) return false
    await scheduleDbWrite('ai-orchestrator.automation.delete', async () => {
      await databaseModule.getDb().delete(aiAutomations).where(eq(aiAutomations.id, automationId))
    })
    return true
  }

  async createAutomationRun(run: AiAutomationRunRecord): Promise<void> {
    await scheduleDbWrite('ai-orchestrator.automation-run.create', async () => {
      await databaseModule
        .getDb()
        .insert(aiAutomationRuns)
        .values({
          id: run.id,
          automationId: run.automationId,
          orchestratorRunId: run.orchestratorRunId ?? null,
          triggerType: run.triggerType,
          status: run.status,
          approved: run.approved,
          missedCount: run.missedCount,
          payload: serializeJson(run.payload),
          error: run.error ?? null,
          policyVersion: run.policyVersion,
          approvalReason: run.approvalReason ?? null,
          createdAt: run.createdAt,
          startedAt: run.startedAt ?? null,
          completedAt: run.completedAt ?? null,
          updatedAt: run.updatedAt
        })
    })
  }

  async updateAutomationRun(
    runId: string,
    patch: Partial<Omit<AiAutomationRunRecord, 'id' | 'automationId' | 'createdAt'>>
  ): Promise<void> {
    const now = Date.now()
    await scheduleDbWrite('ai-orchestrator.automation-run.update', async () => {
      await databaseModule
        .getDb()
        .update(aiAutomationRuns)
        .set({
          ...(patch.orchestratorRunId !== undefined
            ? { orchestratorRunId: patch.orchestratorRunId }
            : {}),
          ...(patch.triggerType !== undefined ? { triggerType: patch.triggerType } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.approved !== undefined ? { approved: patch.approved } : {}),
          ...(patch.missedCount !== undefined ? { missedCount: patch.missedCount } : {}),
          ...(patch.payload !== undefined ? { payload: JSON.stringify(patch.payload) } : {}),
          ...(patch.error !== undefined ? { error: patch.error } : {}),
          ...(patch.policyVersion !== undefined ? { policyVersion: patch.policyVersion } : {}),
          ...(patch.approvalReason !== undefined ? { approvalReason: patch.approvalReason } : {}),
          ...(patch.startedAt !== undefined ? { startedAt: patch.startedAt } : {}),
          ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
          updatedAt: now
        })
        .where(eq(aiAutomationRuns.id, runId))
    })
  }

  async getAutomationRun(runId: string): Promise<AiAutomationRunRecord | null> {
    const rows = await databaseModule
      .getDb()
      .select()
      .from(aiAutomationRuns)
      .where(eq(aiAutomationRuns.id, runId))
      .limit(1)
    return rows[0] ? mapAutomationRun(rows[0]) : null
  }

  async countAutomationRunsSince(automationId: string, since: number): Promise<number> {
    const rows = await databaseModule
      .getDb()
      .select({ id: aiAutomationRuns.id })
      .from(aiAutomationRuns)
      .where(
        and(eq(aiAutomationRuns.automationId, automationId), gte(aiAutomationRuns.createdAt, since))
      )
    return rows.length
  }

  async listRecoverableAutomationRuns(): Promise<AiAutomationRunRecord[]> {
    const rows = await databaseModule
      .getDb()
      .select()
      .from(aiAutomationRuns)
      .where(
        or(
          eq(aiAutomationRuns.status, 'queued'),
          eq(aiAutomationRuns.status, 'running'),
          eq(aiAutomationRuns.status, 'interrupted')
        )
      )
      .orderBy(aiAutomationRuns.createdAt)
    return rows.map(mapAutomationRun)
  }

  /**
   * Automation runs left `queued` or `running` by the last process become `interrupted`, which the
   * scheduler's own recovery then picks up. Orchestrator runs are not touched here: the
   * orchestrator decides, run by run, whether one can resume and interrupts the rest itself, with
   * the reason it recorded (`AiCliOrchestrator.recoverPersistedRuns`).
   */
  private async markInterruptedRuns(): Promise<void> {
    const now = Date.now()
    await scheduleDbWrite(
      'ai-orchestrator.recovery.mark-interrupted',
      async () => {
        await databaseModule
          .getDb()
          .update(aiAutomationRuns)
          .set({ status: 'interrupted', error: 'Host restarted during execution', updatedAt: now })
          .where(or(eq(aiAutomationRuns.status, 'queued'), eq(aiAutomationRuns.status, 'running')))
      },
      { priority: 'critical' }
    )
  }
}

export const aiOrchestratorStore = new AiOrchestratorStore()
export { DEFAULT_PROFILE_ID }
