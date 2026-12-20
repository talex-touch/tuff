import { portableMessageMeta } from '@talex-touch/pi-desktop-reuse/session-fork'
import { and, asc, desc, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { scheduleDbWrite } from '../../db/db-write'
import {
  conversationMessages,
  conversations,
  conversationSyncState,
  conversationWorkspaces,
  localAiCliSessions,
  projects,
  tdsCanvasSessions
} from '../../db/schema'
import { databaseModule } from '../database'
import {
  clearTdsCanvasConversationDeletedTombstone,
  deleteTdsCanvasSessionForConversation,
  hashCanvasConversationId,
  markTdsCanvasConversationDeleted
} from '../tds-capture/canvas-session-cascade'

export type ConversationRole = 'user' | 'assistant'
export type ConversationMessageStatus = 'complete' | 'streaming' | 'failed'

export interface StoredConversationMessage {
  id: string
  role: ConversationRole
  content: string
  status: ConversationMessageStatus
  meta?: Record<string, unknown>
  seq: number
  createdAt: number
}

export interface StoredConversation {
  id: string
  title: string
  projectId: string | null
  createdAt: number
  updatedAt: number
}

export interface ConversationWithMessages extends StoredConversation {
  messages: StoredConversationMessage[]
}

export interface SaveConversationInput {
  id: string
  projectId: string | null
  title: string
  messages: Array<Omit<StoredConversationMessage, 'seq' | 'createdAt'> & { createdAt?: number }>
}

export interface ConversationSyncState {
  conversationId: string
  dirtyAt: number
  deletedAt: number | null
}

export interface ConversationMutation {
  type: 'upsert' | 'delete'
  conversationId: string
  projectId: string | null
  updatedAt: number
  source: 'local' | 'sync'
}

const mutationListeners = new Set<(mutation: ConversationMutation) => void>()

export function subscribeConversationMutations(
  listener: (mutation: ConversationMutation) => void
): () => void {
  mutationListeners.add(listener)
  return () => mutationListeners.delete(listener)
}

export function emitConversationMutation(mutation: ConversationMutation): void {
  for (const listener of mutationListeners) listener(mutation)
}

export interface ConversationMutationFence {
  write: (id: string, operation: () => Promise<void>) => Promise<void>
  remove: (id: string, operation: () => Promise<void>) => Promise<void>
}

let mutationFence: ConversationMutationFence | undefined

export function registerConversationMutationFence(fence: ConversationMutationFence): () => void {
  mutationFence = fence
  return () => {
    if (mutationFence === fence) mutationFence = undefined
  }
}

function parseMeta(value: string | null): Record<string, unknown> | undefined {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined
  } catch {
    // A row written by a newer build with a shape this one cannot read must not take down the whole
    // thread; the message text is the part the user actually needs back.
    return undefined
  }
}

async function writeConversationSnapshot(
  snapshot: ConversationWithMessages,
  label: string,
  notifySource: ConversationMutation['source'] | null
): Promise<void> {
  const db = databaseModule.getDb()
  let applied = false
  const write = () =>
    scheduleDbWrite(label, async () => {
      applied = await db.transaction(async (tx) => {
        if (notifySource === 'sync') {
          const [local] = await tx
            .select({ projectId: conversations.projectId })
            .from(conversations)
            .where(eq(conversations.id, snapshot.id))
          if (local && local.projectId !== null) return false
        }
        const projectId = snapshot.projectId
        await tx
          .insert(conversations)
          .values({
            id: snapshot.id,
            projectId,
            title: snapshot.title,
            createdAt: snapshot.createdAt,
            updatedAt: snapshot.updatedAt
          })
          .onConflictDoUpdate({
            target: conversations.id,
            set: {
              projectId,
              title: snapshot.title,
              createdAt: snapshot.createdAt,
              updatedAt: snapshot.updatedAt
            }
          })

        let preservedInternalMessages: StoredConversationMessage[] = []
        const preservedLocalBoundaryMetaById = new Map<string, Record<string, unknown>>()
        if (notifySource === 'sync') {
          const existingRows = await tx
            .select()
            .from(conversationMessages)
            .where(eq(conversationMessages.conversationId, snapshot.id))
            .orderBy(asc(conversationMessages.seq), asc(conversationMessages.createdAt))
          const incomingIds = new Set(snapshot.messages.map((message) => message.id))
          for (const row of existingRows) {
            const parsedMeta = row.meta ? parseMeta(row.meta) : undefined
            if (incomingIds.has(row.id)) {
              if (parsedMeta) {
                const localBoundary: Record<string, unknown> = {}
                for (const key of LOCAL_ONLY_HANDOFF_META_KEYS) {
                  if (parsedMeta[key] !== undefined) {
                    localBoundary[key] = parsedMeta[key]
                  }
                }
                if (Object.keys(localBoundary).length > 0) {
                  preservedLocalBoundaryMetaById.set(row.id, localBoundary)
                }
              }
              continue
            }
            const mapped: StoredConversationMessage = {
              id: row.id,
              role: row.role as StoredConversationMessage['role'],
              content: row.content,
              status: row.status as StoredConversationMessage['status'],
              seq: row.seq,
              createdAt: row.createdAt,
              ...(parsedMeta ? { meta: parsedMeta } : {})
            }
            if (isOrchestrationInternalMessage(mapped)) {
              preservedInternalMessages.push(mapped)
            }
          }
        }

        await tx
          .delete(conversationMessages)
          .where(eq(conversationMessages.conversationId, snapshot.id))

        const mergedIncomingMessages =
          preservedLocalBoundaryMetaById.size > 0
            ? snapshot.messages.map((message) => {
                const preserved = preservedLocalBoundaryMetaById.get(message.id)
                if (!preserved) return message
                return {
                  ...message,
                  meta: { ...(message.meta ?? {}), ...preserved }
                }
              })
            : snapshot.messages
        const finalMessages =
          preservedInternalMessages.length > 0
            ? [...mergedIncomingMessages, ...preservedInternalMessages]
            : mergedIncomingMessages

        if (finalMessages.length > 0) {
          await tx.insert(conversationMessages).values(
            finalMessages.map((message, index) => ({
              id: message.id,
              conversationId: snapshot.id,
              role: message.role,
              content: message.content,
              status: message.status,
              meta: message.meta ? JSON.stringify(message.meta) : null,
              seq: index,
              createdAt: message.createdAt
            }))
          )
        }

        const [workspaceMeta] = await tx
          .select({
            sessionRole: conversationWorkspaces.sessionRole,
            parentSessionId: conversationWorkspaces.parentSessionId
          })
          .from(conversationWorkspaces)
          .where(eq(conversationWorkspaces.conversationId, snapshot.id))
          .limit(1)
        const isLocalOnlyOrchestrationSession = Boolean(
          workspaceMeta && (workspaceMeta.sessionRole === 'worker' || workspaceMeta.parentSessionId)
        )

        if (
          notifySource === 'local' &&
          snapshot.projectId === null &&
          !isLocalOnlyOrchestrationSession
        ) {
          await tx
            .insert(conversationSyncState)
            .values({
              conversationId: snapshot.id,
              dirtyAt: snapshot.updatedAt,
              deletedAt: null
            })
            .onConflictDoUpdate({
              target: conversationSyncState.conversationId,
              set: { dirtyAt: snapshot.updatedAt, deletedAt: null }
            })
        } else {
          await tx
            .delete(conversationSyncState)
            .where(eq(conversationSyncState.conversationId, snapshot.id))
        }
        return true
      })
    })
  await (mutationFence ? mutationFence.write(snapshot.id, write) : write())

  if (applied) {
    invalidateConversationSearchIndex(db)
    clearTdsCanvasConversationDeletedTombstone(snapshot.id)
  }

  if (notifySource && applied) {
    emitConversationMutation({
      type: 'upsert',
      conversationId: snapshot.id,
      projectId: snapshot.projectId,
      updatedAt: snapshot.updatedAt,
      source: notifySource
    })
  }
}

export async function listConversations(limit = 200): Promise<StoredConversation[]> {
  const db = databaseModule.getDb()
  const rows = await db
    .select()
    .from(conversations)
    .orderBy(desc(conversations.updatedAt))
    .limit(limit)
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    projectId: row.projectId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }))
}

/**
 * Default cap on conversation search hits. Small on purpose: these are candidates in a command
 * bar, and a query like `the` would otherwise fill the result list with history.
 */
export const CONVERSATION_SEARCH_LIMIT = 6

/** How many content rows to scan per wanted hit, so one chatty thread cannot use the whole budget. */
const CONVERSATION_CONTENT_SCAN_FACTOR = 4

/**
 * Maximum number of recent conversations to inspect for message body content matches.
 * Scoping content search to the most recent conversations prevents unbounded whole-table scans
 * across years of chat messages on every keystroke, allowing SQLite to leverage idx_conversation_messages_thread.
 */
export const CONVERSATION_CONTENT_MAX_SEARCH_THREADS = 150

export interface SearchConversationsOptions {
  /** Maximum number of recent conversations to scan messages for. Defaults to CONVERSATION_CONTENT_MAX_SEARCH_THREADS. */
  maxRecentThreads?: number
  /** Optional abort signal so superseded keystrokes cancel cleanly without unnecessary work. */
  signal?: AbortSignal
}

interface IndexedConversationTitle {
  id: string
  title: string
  titleLower: string
  updatedAt: number
}

interface IndexedConversationMessage {
  seq: number
  content: string
  contentLower: string
}

interface ConversationSearchIndexSnapshot {
  titles: IndexedConversationTitle[]
  messagesByConversation: Map<string, IndexedConversationMessage[]>
  indexedRecentThreads: number
}

interface ConversationSearchIndexState {
  generation: number
  snapshot: ConversationSearchIndexSnapshot | null
  loading: Promise<ConversationSearchIndexSnapshot | null> | null
}

/**
 * Per-database bounded in-memory index for conversation search.
 * Keyed by Drizzle `db` instance identity via WeakMap so isolated test databases never share state
 * and production searches execute in <0.1ms with zero main-thread SQLite scans after initial warm.
 */
const conversationSearchIndexByDb = new WeakMap<object, ConversationSearchIndexState>()

function getSearchIndexState(db: object): ConversationSearchIndexState {
  let state = conversationSearchIndexByDb.get(db)
  if (!state) {
    state = { generation: 0, snapshot: null, loading: null }
    conversationSearchIndexByDb.set(db, state)
  }
  return state
}

/** Invalidate the in-memory conversation search cache for a database (or the active default DB). */
export function invalidateConversationSearchIndex(db?: object): void {
  const target =
    db ??
    (() => {
      try {
        return databaseModule.getDb()
      } catch {
        return null
      }
    })()
  if (!target) return
  const state = conversationSearchIndexByDb.get(target)
  if (!state) return
  state.generation += 1
  state.snapshot = null
  state.loading = null
}

async function loadConversationSearchIndex(
  db: ReturnType<typeof databaseModule.getDb>,
  requiredRecentThreads: number
): Promise<ConversationSearchIndexSnapshot | null> {
  const state = getSearchIndexState(db)
  if (state.snapshot && state.snapshot.indexedRecentThreads >= requiredRecentThreads) {
    return state.snapshot
  }
  if (
    state.loading &&
    (!state.snapshot || state.snapshot.indexedRecentThreads < requiredRecentThreads)
  ) {
    const inFlight = await state.loading
    if (inFlight && inFlight.indexedRecentThreads >= requiredRecentThreads) {
      return inFlight
    }
  }

  const generation = state.generation
  const windowSize = Math.max(CONVERSATION_CONTENT_MAX_SEARCH_THREADS, requiredRecentThreads)

  const loader = (async (): Promise<ConversationSearchIndexSnapshot | null> => {
    const titleRows = await db
      .select({
        id: conversations.id,
        title: conversations.title,
        updatedAt: conversations.updatedAt
      })
      .from(conversations)
      .orderBy(desc(conversations.updatedAt))

    const titles: IndexedConversationTitle[] = titleRows.map((row) => ({
      id: row.id,
      title: row.title,
      titleLower: row.title.toLowerCase(),
      updatedAt: row.updatedAt
    }))

    const messagesByConversation = new Map<string, IndexedConversationMessage[]>()
    if (titles.length > 0 && windowSize > 0) {
      const contentRows = await db
        .select({
          conversationId: conversationMessages.conversationId,
          seq: conversationMessages.seq,
          content: conversationMessages.content
        })
        .from(conversationMessages)
        .innerJoin(conversations, eq(conversationMessages.conversationId, conversations.id))
        .where(
          sql`${conversations.id} IN (
            SELECT ${conversations.id} FROM ${conversations}
            ORDER BY ${conversations.updatedAt} DESC
            LIMIT ${windowSize}
          )`
        )
        .orderBy(desc(conversations.updatedAt), asc(conversationMessages.seq))

      for (const row of contentRows) {
        let list = messagesByConversation.get(row.conversationId)
        if (!list) {
          list = []
          messagesByConversation.set(row.conversationId, list)
        }
        list.push({
          seq: row.seq,
          content: row.content,
          contentLower: row.content.toLowerCase()
        })
      }
    }

    const snapshot: ConversationSearchIndexSnapshot = {
      titles,
      messagesByConversation,
      indexedRecentThreads: windowSize
    }
    if (state.generation === generation) {
      state.snapshot = snapshot
    }
    return snapshot
  })().finally(() => {
    if (state.loading === loader) {
      state.loading = null
    }
  })

  state.loading = loader
  return loader
}

/** Characters of context kept around the match, in code points rather than UTF-16 units. */
const EXCERPT_WINDOW = 96

/** Characters kept before the match, so the row leads with the words the user typed. */
const EXCERPT_LEAD = 24

export interface ConversationSearchHit {
  id: string
  title: string
  updatedAt: number
  /** The message text the query reached, windowed around the match; `''` for a title-only hit. */
  excerpt: string
}

/**
 * Conversations whose title or message text contains `term`.
 *
 * Title hits first, then content hits, newest-first inside each group: a thread whose own name
 * matches is a stronger signal than one that merely mentions the words somewhere in its history.
 * Within one thread the *earliest* matching message supplies the excerpt, so a long chat reports
 * where the phrase first appeared rather than where it was last repeated.
 *
 * Backed by a bounded per-DB in-memory index (all thread titles + recent `maxRecentThreads`
 * message bodies, invalidated on every mutation) so keystrokes execute in sub-millisecond RAM
 * without running full-table `instr()` scans on the main thread. Literal substring matching treats
 * `%` and `_` as ordinary characters.
 */
export async function searchConversations(
  term: string,
  limit = CONVERSATION_SEARCH_LIMIT,
  options?: SearchConversationsOptions
): Promise<ConversationSearchHit[]> {
  if (options?.signal?.aborted) return []
  const needle = term.trim().toLowerCase()
  if (!needle || limit <= 0) return []

  const db = databaseModule.getDb()
  const maxRecentThreads = Math.max(
    0,
    options?.maxRecentThreads ?? CONVERSATION_CONTENT_MAX_SEARCH_THREADS
  )
  const snapshot = await loadConversationSearchIndex(db, maxRecentThreads)
  if (!snapshot || options?.signal?.aborted) return []

  const hits: ConversationSearchHit[] = []
  const seen = new Set<string>()

  // Phase 1: title hits across all conversations, newest-first.
  for (let index = 0; index < snapshot.titles.length; index += 1) {
    const entry = snapshot.titles[index]!
    if (entry.titleLower.includes(needle)) {
      seen.add(entry.id)
      hits.push({
        id: entry.id,
        title: entry.title,
        updatedAt: entry.updatedAt,
        excerpt: ''
      })
      if (hits.length >= limit) return hits
    }
  }

  // Phase 2: message content hits across the top `maxRecentThreads` conversations, newest-first,
  // selecting the earliest (`seq ASC`) matching message inside each thread.
  const scanThreads = Math.min(snapshot.titles.length, maxRecentThreads)
  const maxMessageScans = Math.max(limit * CONVERSATION_CONTENT_SCAN_FACTOR, scanThreads)
  let scannedThreads = 0
  for (let index = 0; index < scanThreads && scannedThreads < maxMessageScans; index += 1) {
    if (options?.signal?.aborted) return []
    const entry = snapshot.titles[index]!
    scannedThreads += 1
    if (seen.has(entry.id)) continue
    const messages = snapshot.messagesByConversation.get(entry.id)
    if (!messages || messages.length === 0) continue

    for (let msgIndex = 0; msgIndex < messages.length; msgIndex += 1) {
      const msg = messages[msgIndex]!
      if (msg.contentLower.includes(needle)) {
        seen.add(entry.id)
        hits.push({
          id: entry.id,
          title: entry.title,
          updatedAt: entry.updatedAt,
          excerpt: buildConversationExcerpt(msg.content, needle)
        })
        if (hits.length >= limit) return hits
        break
      }
    }
  }

  return hits
}

/**
 * A readable window of `content` around the first occurrence of `needle`.
 *
 * Collapsing whitespace first is what makes an excerpt legible: message bodies are Markdown, so a
 * matched phrase often sits inside a wrapped paragraph or a list item. Code points are counted
 * rather than UTF-16 units so the window cannot cut an emoji in half and leave a broken glyph in
 * the row.
 */
function buildConversationExcerpt(content: string, needle: string): string {
  const flattened = content.replace(/\s+/g, ' ').trim()
  if (!flattened) return ''

  const characters = Array.from(flattened)
  const matchIndex = flattened.toLowerCase().indexOf(needle)
  const matchOffset = matchIndex < 0 ? 0 : Array.from(flattened.slice(0, matchIndex)).length
  const start = Math.max(0, matchOffset - EXCERPT_LEAD)
  const window = characters.slice(start, start + EXCERPT_WINDOW).join('')

  return `${start > 0 ? '…' : ''}${window}${start + EXCERPT_WINDOW < characters.length ? '…' : ''}`
}

export async function getConversation(id: string): Promise<ConversationWithMessages | null> {
  const db = databaseModule.getDb()
  const [conversation] = await db.select().from(conversations).where(eq(conversations.id, id))
  if (!conversation) return null

  const rows = await db
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, id))
    .orderBy(asc(conversationMessages.seq))

  return {
    id: conversation.id,
    projectId: conversation.projectId,
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    messages: rows.map((row) => ({
      id: row.id,
      role: row.role as ConversationRole,
      content: row.content,
      status: row.status as ConversationMessageStatus,
      meta: parseMeta(row.meta),
      seq: row.seq,
      createdAt: row.createdAt
    }))
  }
}

/**
 * Writes the whole thread.
 *
 * Replace-all rather than an append log because a turn is not append-only: streaming rewrites the
 * assistant message in place, retry clears and refills it, and stop can drop it entirely. Reconciling
 * those against stored rows would need the renderer to track a per-message dirty state it has no
 * other reason to keep. Threads are a few dozen short rows, so rewriting one is cheap.
 */
export async function saveConversation(input: SaveConversationInput): Promise<StoredConversation> {
  if (input.projectId !== null) {
    if (typeof input.projectId !== 'string' || !/^[A-Z0-9-]{1,128}$/i.test(input.projectId)) {
      throw new Error('CONVERSATION_PROJECT_INVALID')
    }
    const [project] = await databaseModule
      .getDb()
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, input.projectId))
    if (!project) throw new Error('CONVERSATION_PROJECT_INVALID')
  }
  const db = databaseModule.getDb()
  const now = Date.now()
  const [existing] = await db.select().from(conversations).where(eq(conversations.id, input.id))
  const snapshot: ConversationWithMessages = {
    id: input.id,
    title: input.title,
    projectId: input.projectId,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    messages: input.messages.map((message, index) => ({
      ...message,
      seq: index,
      createdAt: message.createdAt ?? now
    }))
  }

  await writeConversationSnapshot(snapshot, 'conversation.save', 'local')
  return {
    id: snapshot.id,
    title: snapshot.title,
    projectId: snapshot.projectId,
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt
  }
}

export async function deleteConversation(id: string): Promise<{ deleted: boolean }> {
  const db = databaseModule.getDb()
  const deletedAt = Date.now()
  const canvasKeyHash = hashCanvasConversationId(id)
  let projectId: string | null = null
  let deleted = false
  const remove = () =>
    scheduleDbWrite('conversation.delete', async () => {
      let markedTombstone = false
      try {
        await db.transaction(async (tx) => {
          const [conversation] = await tx
            .select({ projectId: conversations.projectId })
            .from(conversations)
            .where(eq(conversations.id, id))
          if (!conversation) return
          projectId = conversation.projectId
          markTdsCanvasConversationDeleted(id)
          markedTombstone = true
          await tx.delete(localAiCliSessions).where(eq(localAiCliSessions.conversationId, id))
          if (canvasKeyHash) {
            await tx.delete(tdsCanvasSessions).where(eq(tdsCanvasSessions.keyHash, canvasKeyHash))
          }
          await tx.delete(conversations).where(eq(conversations.id, id))
          if (projectId === null) {
            await tx
              .insert(conversationSyncState)
              .values({ conversationId: id, dirtyAt: deletedAt, deletedAt })
              .onConflictDoUpdate({
                target: conversationSyncState.conversationId,
                set: { dirtyAt: deletedAt, deletedAt }
              })
          } else {
            await tx
              .delete(conversationSyncState)
              .where(eq(conversationSyncState.conversationId, id))
          }
          deleted = true
        })
      } catch (error) {
        if (markedTombstone) {
          clearTdsCanvasConversationDeletedTombstone(id)
        }
        throw error
      }
    })
  await (mutationFence ? mutationFence.remove(id, remove) : remove())
  if (deleted) {
    invalidateConversationSearchIndex(db)
    await deleteTdsCanvasSessionForConversation(id)
    emitConversationMutation({
      type: 'delete',
      conversationId: id,
      projectId,
      updatedAt: deletedAt,
      source: 'local'
    })
  }
  return { deleted: true }
}

export async function renameConversation(id: string, title: string): Promise<{ renamed: boolean }> {
  const db = databaseModule.getDb()
  const updatedAt = Date.now()
  let projectId: string | null = null
  let renamed = false
  await scheduleDbWrite('conversation.rename', async () => {
    await db.transaction(async (tx) => {
      const [conversation] = await tx
        .select({ projectId: conversations.projectId })
        .from(conversations)
        .where(eq(conversations.id, id))
      if (!conversation) return
      projectId = conversation.projectId
      await tx.update(conversations).set({ title, updatedAt }).where(eq(conversations.id, id))
      if (projectId === null) {
        await tx
          .insert(conversationSyncState)
          .values({ conversationId: id, dirtyAt: updatedAt, deletedAt: null })
          .onConflictDoUpdate({
            target: conversationSyncState.conversationId,
            set: { dirtyAt: updatedAt, deletedAt: null }
          })
      } else {
        await tx.delete(conversationSyncState).where(eq(conversationSyncState.conversationId, id))
      }
      renamed = true
    })
  })
  if (renamed) {
    invalidateConversationSearchIndex(db)
    emitConversationMutation({
      type: 'upsert',
      conversationId: id,
      projectId,
      updatedAt,
      source: 'local'
    })
  }
  return { renamed: true }
}

const LOCAL_ONLY_HANDOFF_META_KEYS = ['cliSwitch', 'providerHandoff'] as const

const LOCAL_ONLY_ORCHESTRATION_META_KEYS = [
  'orchestrationInternal',
  'orchestrationDispatchKind',
  'executorProfileId',
  'runGroupId',
  'taskId',
  ...LOCAL_ONLY_HANDOFF_META_KEYS
] as const

/**
 * Returns true for internal orchestration control-plane turns (`continuation_wakeup`,
 * `human_answer`, or explicitly flagged `orchestrationInternal: true`) that MUST stay local-only
 * and never be packaged into cloud sync snapshots.
 */
export function isOrchestrationInternalMessage(message: {
  meta?: Record<string, unknown> | null
}): boolean {
  const meta = message.meta
  if (!meta || typeof meta !== 'object') return false
  return (
    meta.orchestrationInternal === true ||
    meta.orchestrationDispatchKind === 'continuation_wakeup' ||
    meta.orchestrationDispatchKind === 'human_answer'
  )
}

function sanitizeSyncMessageMeta(
  meta: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  const portable = portableMessageMeta(meta)
  if (!portable) return undefined
  let stripped = false
  const next: Record<string, unknown> = { ...portable }
  for (const key of LOCAL_ONLY_ORCHESTRATION_META_KEYS) {
    if (key in next) {
      delete next[key]
      stripped = true
    }
  }
  if (!stripped) return portable
  return Object.keys(next).length > 0 ? next : undefined
}

export async function listConversationIdsForSync(): Promise<string[]> {
  const rows = await databaseModule
    .getDb()
    .select({ id: conversations.id })
    .from(conversations)
    .leftJoin(conversationWorkspaces, eq(conversationWorkspaces.conversationId, conversations.id))
    .where(
      and(
        isNull(conversations.projectId),
        isNull(conversationWorkspaces.parentSessionId),
        or(
          isNull(conversationWorkspaces.sessionRole),
          ne(conversationWorkspaces.sessionRole, 'worker')
        )
      )
    )
  return rows.map((row) => row.id)
}

export async function listConversationSyncStates(): Promise<ConversationSyncState[]> {
  return databaseModule
    .getDb()
    .select({
      conversationId: conversationSyncState.conversationId,
      dirtyAt: conversationSyncState.dirtyAt,
      deletedAt: conversationSyncState.deletedAt
    })
    .from(conversationSyncState)
    .leftJoin(conversations, eq(conversations.id, conversationSyncState.conversationId))
    .leftJoin(
      conversationWorkspaces,
      eq(conversationWorkspaces.conversationId, conversationSyncState.conversationId)
    )
    .where(
      and(
        isNull(conversations.projectId),
        isNull(conversationWorkspaces.parentSessionId),
        or(
          isNull(conversationWorkspaces.sessionRole),
          ne(conversationWorkspaces.sessionRole, 'worker')
        ),
        or(isNotNull(conversations.id), isNotNull(conversationSyncState.deletedAt))
      )
    )
}

export async function isConversationSyncEligible(id: string): Promise<boolean> {
  const [row] = await databaseModule
    .getDb()
    .select({ id: conversations.id })
    .from(conversations)
    .leftJoin(conversationWorkspaces, eq(conversationWorkspaces.conversationId, conversations.id))
    .where(
      and(
        eq(conversations.id, id),
        isNull(conversations.projectId),
        isNull(conversationWorkspaces.parentSessionId),
        or(
          isNull(conversationWorkspaces.sessionRole),
          ne(conversationWorkspaces.sessionRole, 'worker')
        )
      )
    )
    .limit(1)
  return Boolean(row)
}

export async function getConversationSyncState(id: string): Promise<ConversationSyncState | null> {
  const [row] = await databaseModule
    .getDb()
    .select({
      conversationId: conversationSyncState.conversationId,
      dirtyAt: conversationSyncState.dirtyAt,
      deletedAt: conversationSyncState.deletedAt
    })
    .from(conversationSyncState)
    .leftJoin(conversations, eq(conversations.id, conversationSyncState.conversationId))
    .leftJoin(
      conversationWorkspaces,
      eq(conversationWorkspaces.conversationId, conversationSyncState.conversationId)
    )
    .where(
      and(
        eq(conversationSyncState.conversationId, id),
        isNull(conversations.projectId),
        isNull(conversationWorkspaces.parentSessionId),
        or(
          isNull(conversationWorkspaces.sessionRole),
          ne(conversationWorkspaces.sessionRole, 'worker')
        ),
        or(isNotNull(conversations.id), isNotNull(conversationSyncState.deletedAt))
      )
    )
  return row ?? null
}

export async function clearConversationSyncState(
  id: string,
  expectedDirtyAt: number
): Promise<void> {
  const db = databaseModule.getDb()
  await scheduleDbWrite('conversation.sync-state.clear', () =>
    db
      .delete(conversationSyncState)
      .where(
        and(
          eq(conversationSyncState.conversationId, id),
          eq(conversationSyncState.dirtyAt, expectedDirtyAt)
        )
      )
  )
}

export type ConversationSyncSnapshot = Omit<ConversationWithMessages, 'projectId'>

export function toConversationSyncSnapshot(
  conversation: ConversationWithMessages
): ConversationSyncSnapshot {
  if (conversation.projectId !== null) {
    throw new Error('CONVERSATION_PROJECT_SYNC_EXCLUDED')
  }
  const { projectId: _localProjectId, ...snapshot } = conversation
  return {
    ...snapshot,
    messages: snapshot.messages
      .filter((message) => !isOrchestrationInternalMessage(message))
      .map((message, index) => ({
        ...message,
        seq: index,
        meta: sanitizeSyncMessageMeta(message.meta)
      }))
  }
}

export async function applyConversationSyncSnapshot(
  snapshot: ConversationSyncSnapshot
): Promise<void> {
  await writeConversationSnapshot(
    { ...snapshot, projectId: null },
    'conversation.sync-apply',
    'sync'
  )
}

export async function applyConversationSyncDeletion(id: string, deletedAt: number): Promise<void> {
  const db = databaseModule.getDb()
  const canvasKeyHash = hashCanvasConversationId(id)
  let applied = false
  const remove = () =>
    scheduleDbWrite('conversation.sync-delete', async () => {
      let markedTombstone = false
      try {
        applied = await db.transaction(async (tx) => {
          const [local] = await tx
            .select({ projectId: conversations.projectId })
            .from(conversations)
            .where(eq(conversations.id, id))
          if (local && local.projectId !== null) return false
          markTdsCanvasConversationDeleted(id)
          markedTombstone = true
          await tx.delete(localAiCliSessions).where(eq(localAiCliSessions.conversationId, id))
          if (canvasKeyHash) {
            await tx.delete(tdsCanvasSessions).where(eq(tdsCanvasSessions.keyHash, canvasKeyHash))
          }
          await tx.delete(conversations).where(eq(conversations.id, id))
          await tx.delete(conversationSyncState).where(eq(conversationSyncState.conversationId, id))
          return true
        })
      } catch (error) {
        if (markedTombstone) {
          clearTdsCanvasConversationDeletedTombstone(id)
        }
        throw error
      }
    })
  await (mutationFence ? mutationFence.remove(id, remove) : remove())
  if (applied) {
    invalidateConversationSearchIndex(db)
    await deleteTdsCanvasSessionForConversation(id)
    emitConversationMutation({
      type: 'delete',
      conversationId: id,
      projectId: null,
      updatedAt: deletedAt,
      source: 'sync'
    })
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeConversationSyncSnapshot(value: unknown): ConversationSyncSnapshot | null {
  if (!isRecord(value) || !Array.isArray(value.messages)) return null
  if (
    (value.projectId !== undefined && value.projectId !== null) ||
    typeof value.id !== 'string' ||
    typeof value.title !== 'string' ||
    typeof value.createdAt !== 'number' ||
    !Number.isFinite(value.createdAt) ||
    typeof value.updatedAt !== 'number' ||
    !Number.isFinite(value.updatedAt)
  ) {
    return null
  }

  const messages: StoredConversationMessage[] = []
  for (const [index, candidate] of value.messages.entries()) {
    if (!isRecord(candidate)) return null
    const role = candidate.role
    const status = candidate.status
    if (
      typeof candidate.id !== 'string' ||
      (role !== 'user' && role !== 'assistant') ||
      typeof candidate.content !== 'string' ||
      (status !== 'complete' && status !== 'streaming' && status !== 'failed') ||
      typeof candidate.createdAt !== 'number' ||
      !Number.isFinite(candidate.createdAt)
    ) {
      return null
    }
    messages.push({
      id: candidate.id,
      role,
      content: candidate.content,
      status,
      meta: isRecord(candidate.meta) ? portableMessageMeta(candidate.meta) : undefined,
      seq: index,
      createdAt: candidate.createdAt
    })
  }

  return {
    id: value.id,
    title: value.title,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    messages
  }
}
