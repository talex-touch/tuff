import type { LocalAiCliProviderId } from '@talex-touch/utils/transport/events/local-ai-cli'
import { isLocalAiCliProviderId } from '@talex-touch/utils/transport/events/local-ai-cli'
import { randomUUID } from 'node:crypto'
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm'
import { scheduleDbWrite } from '../../db/db-write'
import { localAiCliSessions } from '../../db/schema'
import { databaseModule } from '../database'

export type LocalAiCliSessionState = 'available' | 'missing' | 'conflict'
export type LocalAiCliSessionOrigin = 'tuff' | 'discovered'

export interface StoredLocalAiCliSession {
  id: string
  conversationId: string | null
  projectId: string | null
  provider: LocalAiCliProviderId
  projectRoot: string
  nativeSessionId: string
  title: string
  state: LocalAiCliSessionState
  origin: LocalAiCliSessionOrigin
  expectedHeadId: string | null
  syncedThroughMessageSeq: number | null
  createdAt: number
  updatedAt: number
  lastSeenAt: number
}

export interface UpsertLocalAiCliSessionInput {
  conversationId?: string
  projectId: string | null
  provider: LocalAiCliProviderId
  projectRoot: string
  nativeSessionId: string
  prompt: string
  expectedHeadId?: string | null
  syncedThroughMessageSeq?: number | null
}

export interface UpsertConversationExternalCliSessionInput {
  conversationId: string
  provider: LocalAiCliProviderId | 'omp' | (string & {})
  projectRoot: string
  nativeSessionId: string
  projectId?: string | null
  title?: string
  expectedHeadId?: string | null
  syncedThroughMessageSeq?: number | null
}

export interface UpsertDiscoveredLocalAiCliSessionInput {
  projectId: string
  provider: LocalAiCliProviderId
  projectRoot: string
  nativeSessionId: string
  title: string
  expectedHeadId: string | null
  createdAt: number
  updatedAt: number
}

export interface LocalAiCliSessionMutation {
  sessionRef: string
  projectId: string | null
  type: 'upsert' | 'forget'
}

const EXTERNAL_CLI_PROVIDER_ALIASES: Readonly<Record<string, LocalAiCliProviderId>> = {
  pi: 'pi',
  'pi-cli': 'pi',
  pie: 'pi',
  'pi-coding-agent': 'pi',
  codex: 'codex',
  'codex-cli': 'codex',
  claude: 'claude',
  'claude-cli': 'claude',
  'claude-code': 'claude',
  omp: 'oh-my-pi',
  'omp-cli': 'oh-my-pi',
  'oh-my-pi': 'oh-my-pi',
  antigravity: 'antigravity',
  'antigravity-cli': 'antigravity',
  opencode: 'opencode',
  'opencode-cli': 'opencode',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  kiro: 'kiro',
  'kiro-cli': 'kiro',
  cursor: 'cursor',
  'cursor-cli': 'cursor',
  'cursor-agent': 'cursor'
}

export function normalizeLocalAiCliProviderId(
  raw: string | null | undefined
): LocalAiCliProviderId | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return null
  if (isLocalAiCliProviderId(normalized)) return normalized
  return EXTERNAL_CLI_PROVIDER_ALIASES[normalized] ?? null
}

const mutationListeners = new Set<(mutation: LocalAiCliSessionMutation) => void>()

export function subscribeLocalAiCliSessionMutations(
  listener: (mutation: LocalAiCliSessionMutation) => void
): () => void {
  mutationListeners.add(listener)
  return () => mutationListeners.delete(listener)
}

function publishSessionMutation(
  session: Pick<StoredLocalAiCliSession, 'id' | 'projectId'>,
  type: LocalAiCliSessionMutation['type']
): void {
  const mutation = { sessionRef: session.id, projectId: session.projectId, type }
  for (const listener of mutationListeners) listener(mutation)
}

function asStoredSession(row: typeof localAiCliSessions.$inferSelect): StoredLocalAiCliSession {
  if (
    !isLocalAiCliProviderId(row.provider) ||
    (row.state !== 'available' && row.state !== 'missing' && row.state !== 'conflict') ||
    (row.origin !== 'tuff' && row.origin !== 'discovered')
  ) {
    throw new Error('LOCAL_AI_CLI_SESSION_INVALID')
  }
  return {
    ...row,
    provider: row.provider as LocalAiCliProviderId,
    state: row.state as LocalAiCliSessionState,
    origin: row.origin as LocalAiCliSessionOrigin,
    syncedThroughMessageSeq:
      typeof row.syncedThroughMessageSeq === 'number' ? row.syncedThroughMessageSeq : null
  }
}

function normalizeSyncedThroughMessageSeq(
  value: number | null | undefined
): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  // -1 is the explicit sentinel for a newly created/rotated session with 0 completed turns synced,
  // distinct from NULL (legacy pre-0061 rows that use assistant-turn watermark inference).
  if (typeof value === 'number' && Number.isInteger(value) && value >= -1) {
    return value
  }
  return undefined
}

function boundedPromptTitle(prompt: string): string {
  const firstLine = prompt
    .split(/\r?\n/u)
    .find((line) => line.trim())
    ?.trim()
  return firstLine ? Array.from(firstLine).slice(0, 120).join('') : ''
}

export async function listLocalAiCliSessions(
  projectId?: string | null
): Promise<StoredLocalAiCliSession[]> {
  const db = databaseModule.getDb()
  const query = db.select().from(localAiCliSessions)
  const rows =
    projectId === undefined
      ? await query
          .where(isNull(localAiCliSessions.conversationId))
          .orderBy(desc(localAiCliSessions.lastSeenAt))
      : await query
          .where(
            and(
              isNull(localAiCliSessions.conversationId),
              projectId === null
                ? isNull(localAiCliSessions.projectId)
                : eq(localAiCliSessions.projectId, projectId)
            )
          )
          .orderBy(desc(localAiCliSessions.lastSeenAt))
  return rows.map(asStoredSession)
}

export async function getLocalAiCliSession(
  sessionRef: string
): Promise<StoredLocalAiCliSession | null> {
  const [row] = await databaseModule
    .getDb()
    .select()
    .from(localAiCliSessions)
    .where(eq(localAiCliSessions.id, sessionRef))
  return row ? asStoredSession(row) : null
}

const LEGACY_SINGLE_CONVERSATION_INDEX_NAME = 'uniq_local_ai_cli_sessions_conversation'

async function hasLegacySingleConversationIndex(
  executor: Pick<ReturnType<typeof databaseModule.getDb>, 'all'>
): Promise<boolean> {
  const rows = await executor.all<{ name: string }>(
    sql`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'local_ai_cli_sessions' AND name = ${LEGACY_SINGLE_CONVERSATION_INDEX_NAME} LIMIT 1`
  )
  return rows.length > 0
}

export async function getLocalAiCliSessionForConversation(
  conversationId: string,
  provider?: string
): Promise<StoredLocalAiCliSession | null> {
  let normalizedProvider: LocalAiCliProviderId | null = null
  if (provider !== undefined) {
    normalizedProvider = normalizeLocalAiCliProviderId(provider)
    if (!normalizedProvider) return null
  }
  const whereClause = normalizedProvider
    ? and(
        eq(localAiCliSessions.conversationId, conversationId),
        eq(localAiCliSessions.provider, normalizedProvider)
      )
    : eq(localAiCliSessions.conversationId, conversationId)
  const [row] = await databaseModule
    .getDb()
    .select()
    .from(localAiCliSessions)
    .where(whereClause)
    .orderBy(desc(localAiCliSessions.lastSeenAt), desc(localAiCliSessions.updatedAt))
    .limit(1)
  return row ? asStoredSession(row) : null
}

export async function listLocalAiCliSessionsForConversation(
  conversationId: string
): Promise<StoredLocalAiCliSession[]> {
  const trimmedId = conversationId.trim()
  if (!trimmedId) return []
  const rows = await databaseModule
    .getDb()
    .select()
    .from(localAiCliSessions)
    .where(eq(localAiCliSessions.conversationId, trimmedId))
    .orderBy(desc(localAiCliSessions.lastSeenAt), desc(localAiCliSessions.updatedAt))
  return rows.map(asStoredSession)
}

export async function upsertLocalAiCliSession(
  input: UpsertLocalAiCliSessionInput
): Promise<StoredLocalAiCliSession> {
  const db = databaseModule.getDb()
  const now = Date.now()
  const title = boundedPromptTitle(input.prompt)
  const conversationId = input.conversationId?.trim() || undefined
  const normalizedSyncedSeq = normalizeSyncedThroughMessageSeq(input.syncedThroughMessageSeq)
  const session = await scheduleDbWrite('local-ai-cli-session.upsert', () =>
    db.transaction(async (tx) => {
      const [existingByNative] = await tx
        .select()
        .from(localAiCliSessions)
        .where(
          and(
            eq(localAiCliSessions.provider, input.provider),
            eq(localAiCliSessions.projectRoot, input.projectRoot),
            eq(localAiCliSessions.nativeSessionId, input.nativeSessionId)
          )
        )

      const existingByConversationProvider = conversationId
        ? (
            await tx
              .select()
              .from(localAiCliSessions)
              .where(
                and(
                  eq(localAiCliSessions.conversationId, conversationId),
                  eq(localAiCliSessions.provider, input.provider)
                )
              )
              .orderBy(desc(localAiCliSessions.lastSeenAt), desc(localAiCliSessions.updatedAt))
              .limit(1)
          )[0]
        : undefined

      // Pre-0060 databases enforce a single-column UNIQUE index on conversation_id.
      // Detach rows from other providers only when that legacy index is still present;
      // post-0060 databases use UNIQUE(conversation_id, provider) so providers coexist.
      if (conversationId && (await hasLegacySingleConversationIndex(tx))) {
        await tx
          .update(localAiCliSessions)
          .set({ conversationId: null, updatedAt: now })
          .where(
            and(
              eq(localAiCliSessions.conversationId, conversationId),
              ne(localAiCliSessions.provider, input.provider)
            )
          )
      }

      if (existingByNative) {
        if (
          existingByConversationProvider &&
          existingByConversationProvider.id !== existingByNative.id
        ) {
          await tx
            .update(localAiCliSessions)
            .set({ conversationId: null, updatedAt: now })
            .where(eq(localAiCliSessions.id, existingByConversationProvider.id))
        }
        const [updated] = await tx
          .update(localAiCliSessions)
          .set({
            conversationId:
              conversationId === undefined ? existingByNative.conversationId : conversationId,
            projectId: input.projectId,
            title: existingByNative.title || title,
            state: 'available',
            expectedHeadId:
              input.expectedHeadId === undefined
                ? existingByNative.expectedHeadId
                : input.expectedHeadId,
            syncedThroughMessageSeq:
              normalizedSyncedSeq === undefined
                ? existingByNative.syncedThroughMessageSeq
                : normalizedSyncedSeq,
            updatedAt: now,
            lastSeenAt: now
          })
          .where(eq(localAiCliSessions.id, existingByNative.id))
          .returning()
        if (!updated) throw new Error('LOCAL_AI_CLI_SESSION_WRITE_FAILED')
        return asStoredSession(updated)
      }

      if (existingByConversationProvider) {
        if (existingByConversationProvider.origin === 'discovered') {
          await tx
            .update(localAiCliSessions)
            .set({ conversationId: null, updatedAt: now })
            .where(eq(localAiCliSessions.id, existingByConversationProvider.id))
        } else {
          const [rotated] = await tx
            .update(localAiCliSessions)
            .set({
              projectId: input.projectId,
              provider: input.provider,
              projectRoot: input.projectRoot,
              nativeSessionId: input.nativeSessionId,
              title: existingByConversationProvider.title || title,
              state: 'available',
              expectedHeadId: input.expectedHeadId ?? null,
              syncedThroughMessageSeq: normalizedSyncedSeq ?? null,
              updatedAt: now,
              lastSeenAt: now
            })
            .where(eq(localAiCliSessions.id, existingByConversationProvider.id))
            .returning()
          if (!rotated) throw new Error('LOCAL_AI_CLI_SESSION_WRITE_FAILED')
          return asStoredSession(rotated)
        }
      }

      const [created] = await tx
        .insert(localAiCliSessions)
        .values({
          id: randomUUID(),
          conversationId: conversationId ?? null,
          projectId: input.projectId,
          provider: input.provider,
          projectRoot: input.projectRoot,
          nativeSessionId: input.nativeSessionId,
          title,
          state: 'available',
          origin: 'tuff',
          expectedHeadId: input.expectedHeadId ?? null,
          syncedThroughMessageSeq: normalizedSyncedSeq ?? null,
          createdAt: now,
          updatedAt: now,
          lastSeenAt: now
        })
        .returning()
      if (!created) throw new Error('LOCAL_AI_CLI_SESSION_WRITE_FAILED')
      return asStoredSession(created)
    })
  )
  publishSessionMutation(session, 'upsert')
  return session
}

export async function upsertConversationExternalCliSession(
  input: UpsertConversationExternalCliSessionInput
): Promise<StoredLocalAiCliSession> {
  const conversationId = input.conversationId.trim()
  const projectRoot = input.projectRoot.trim()
  const nativeSessionId = input.nativeSessionId.trim()
  if (!conversationId || !projectRoot || !nativeSessionId) {
    throw new Error('LOCAL_AI_CLI_SESSION_INVALID')
  }
  const provider = normalizeLocalAiCliProviderId(input.provider)
  if (!provider) {
    throw new Error('LOCAL_AI_CLI_PROVIDER_INVALID')
  }
  return await upsertLocalAiCliSession({
    conversationId,
    projectId: input.projectId ?? null,
    provider,
    projectRoot,
    nativeSessionId,
    prompt: input.title ?? '',
    expectedHeadId: input.expectedHeadId,
    syncedThroughMessageSeq: input.syncedThroughMessageSeq
  })
}

export async function getExternalCliSessionForConversation(
  conversationId: string,
  provider?: string
): Promise<StoredLocalAiCliSession | null> {
  const trimmedId = conversationId.trim()
  if (!trimmedId) return null
  return await getLocalAiCliSessionForConversation(trimmedId, provider)
}

export async function clearExternalCliSessionForConversation(
  conversationId: string,
  provider?: string
): Promise<boolean> {
  const trimmedId = conversationId.trim()
  if (!trimmedId) return false
  let normalizedProvider: LocalAiCliProviderId | null = null
  if (provider !== undefined) {
    normalizedProvider = normalizeLocalAiCliProviderId(provider)
    if (!normalizedProvider) return false
  }
  const db = databaseModule.getDb()
  const now = Date.now()
  const mutated = await scheduleDbWrite('local-ai-cli-session.clear-conversation', () =>
    db.transaction(async (tx) => {
      const whereClause = normalizedProvider
        ? and(
            eq(localAiCliSessions.conversationId, trimmedId),
            eq(localAiCliSessions.provider, normalizedProvider)
          )
        : eq(localAiCliSessions.conversationId, trimmedId)
      const rows = await tx.select().from(localAiCliSessions).where(whereClause)
      if (rows.length === 0) return []
      const results: Array<{
        id: string
        projectId: string | null
        type: LocalAiCliSessionMutation['type']
      }> = []
      for (const existing of rows) {
        if (existing.origin === 'discovered') {
          await tx
            .update(localAiCliSessions)
            .set({ conversationId: null, updatedAt: now })
            .where(eq(localAiCliSessions.id, existing.id))
          results.push({ id: existing.id, projectId: existing.projectId, type: 'upsert' })
        } else {
          await tx.delete(localAiCliSessions).where(eq(localAiCliSessions.id, existing.id))
          results.push({ id: existing.id, projectId: existing.projectId, type: 'forget' })
        }
      }
      return results
    })
  )
  if (mutated.length === 0) return false
  for (const item of mutated) {
    publishSessionMutation(item, item.type)
  }
  return true
}

export async function upsertDiscoveredLocalAiCliSessions(
  inputs: readonly UpsertDiscoveredLocalAiCliSessionInput[]
): Promise<{ sessions: StoredLocalAiCliSession[]; created: number }> {
  const db = databaseModule.getDb()
  const now = Date.now()
  const result = await scheduleDbWrite('local-ai-cli-session.discover', () =>
    db.transaction(async (tx) => {
      const sessions: StoredLocalAiCliSession[] = []
      let createdCount = 0

      for (const input of inputs) {
        const sourceUpdatedAt =
          Number.isFinite(input.updatedAt) && input.updatedAt > 0
            ? Math.min(input.updatedAt, now)
            : now
        const sourceCreatedAt =
          Number.isFinite(input.createdAt) && input.createdAt > 0
            ? Math.min(input.createdAt, sourceUpdatedAt)
            : sourceUpdatedAt
        const title = boundedPromptTitle(input.title)
        const [existing] = await tx
          .select()
          .from(localAiCliSessions)
          .where(
            and(
              eq(localAiCliSessions.provider, input.provider),
              eq(localAiCliSessions.projectRoot, input.projectRoot),
              eq(localAiCliSessions.nativeSessionId, input.nativeSessionId)
            )
          )

        if (existing) {
          const [updated] = await tx
            .update(localAiCliSessions)
            .set({
              projectId: input.projectId,
              title: existing.title || title,
              state: existing.state === 'missing' ? 'available' : existing.state,
              updatedAt: now,
              lastSeenAt: Math.max(existing.lastSeenAt, sourceUpdatedAt)
            })
            .where(eq(localAiCliSessions.id, existing.id))
            .returning()
          if (!updated) throw new Error('LOCAL_AI_CLI_SESSION_WRITE_FAILED')
          sessions.push(asStoredSession(updated))
          continue
        }

        const [created] = await tx
          .insert(localAiCliSessions)
          .values({
            id: randomUUID(),
            projectId: input.projectId,
            provider: input.provider,
            projectRoot: input.projectRoot,
            nativeSessionId: input.nativeSessionId,
            title,
            state: 'available',
            origin: 'discovered',
            expectedHeadId: input.expectedHeadId,
            createdAt: sourceCreatedAt,
            updatedAt: now,
            lastSeenAt: sourceUpdatedAt
          })
          .returning()
        if (!created) throw new Error('LOCAL_AI_CLI_SESSION_WRITE_FAILED')
        sessions.push(asStoredSession(created))
        createdCount += 1
      }
      return { sessions, created: createdCount }
    })
  )
  for (const session of result.sessions) publishSessionMutation(session, 'upsert')
  return result
}

export async function markLocalAiCliSessionState(
  sessionRef: string,
  state: LocalAiCliSessionState,
  expectedHeadId?: string
): Promise<StoredLocalAiCliSession> {
  const db = databaseModule.getDb()
  const now = Date.now()
  const [updated] = await scheduleDbWrite('local-ai-cli-session.mark-state', () =>
    db
      .update(localAiCliSessions)
      .set({
        state,
        ...(expectedHeadId === undefined ? {} : { expectedHeadId }),
        updatedAt: now,
        lastSeenAt: now
      })
      .where(eq(localAiCliSessions.id, sessionRef))
      .returning()
  )
  if (!updated) throw new Error('LOCAL_AI_CLI_SESSION_NOT_FOUND')
  const session = asStoredSession(updated)
  publishSessionMutation(session, 'upsert')
  return session
}

export async function touchLocalAiCliSession(
  sessionRef: string,
  expectedHeadId?: string
): Promise<StoredLocalAiCliSession> {
  const db = databaseModule.getDb()
  const now = Date.now()
  const [updated] = await scheduleDbWrite('local-ai-cli-session.touch', () =>
    db
      .update(localAiCliSessions)
      .set({
        ...(expectedHeadId === undefined ? {} : { expectedHeadId }),
        updatedAt: now,
        lastSeenAt: now
      })
      .where(eq(localAiCliSessions.id, sessionRef))
      .returning()
  )
  if (!updated) throw new Error('LOCAL_AI_CLI_SESSION_NOT_FOUND')
  const session = asStoredSession(updated)
  publishSessionMutation(session, 'upsert')
  return session
}

export async function forgetLocalAiCliSession(sessionRef: string): Promise<boolean> {
  const db = databaseModule.getDb()
  const deleted = await scheduleDbWrite('local-ai-cli-session.forget', () =>
    db
      .delete(localAiCliSessions)
      .where(eq(localAiCliSessions.id, sessionRef))
      .returning({ id: localAiCliSessions.id, projectId: localAiCliSessions.projectId })
  )
  const session = deleted[0]
  if (!session) return false
  publishSessionMutation(session, 'forget')
  return true
}
