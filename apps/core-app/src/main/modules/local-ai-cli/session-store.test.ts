/**
 * Regression for local AI CLI session pointers (2026-09-13).
 *
 * A pointer is display metadata for a transcript Tuff does not own: it stores a bounded first-line
 * title and the opaque `sessionRef` row id, and nothing else. Two properties matter here and both
 * are SQLite properties, not plumbing:
 *
 *  - The row's identity is (provider, project_root, native_session_id). Re-observing the same native
 *    session must reuse the same opaque row id — the renderer's sessionRef — rather than minting a
 *    second row, and must never reach back for a later prompt's text, which is how a prompt body
 *    would leak into a synced-looking list.
 *  - The 120 code point title bound counts code points; cutting a UTF-16 string would halve a
 *    CJK/emoji title. Pi head verification is the only thing allowed to move a row between states,
 *    so an ordinary touch must not silently revive a `missing` pointer.
 */
import type { Client } from '@libsql/client'
import type { MainDatabase } from '../../db/db-write'
import type {
  StoredLocalAiCliSession,
  UpsertDiscoveredLocalAiCliSessionInput,
  UpsertLocalAiCliSessionInput
} from './session-store'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '../../db/schema'
import {
  clearExternalCliSessionForConversation,
  forgetLocalAiCliSession,
  getExternalCliSessionForConversation,
  getLocalAiCliSession,
  getLocalAiCliSessionForConversation,
  listLocalAiCliSessions,
  listLocalAiCliSessionsForConversation,
  markLocalAiCliSessionState,
  normalizeLocalAiCliProviderId,
  touchLocalAiCliSession,
  upsertConversationExternalCliSession,
  upsertDiscoveredLocalAiCliSessions,
  upsertLocalAiCliSession
} from './session-store'

const testDir = dirname(fileURLToPath(import.meta.url))
const migrationsFolder = resolve(testDir, '../../../../resources/db/migrations')

let db: MainDatabase
let client: Client
let tempDir: string

vi.mock('../database', () => ({
  databaseModule: {
    getDb: () => db
  }
}))

// The scheduler only serialises; running the task inline keeps these tests about the write itself.
vi.mock('../../db/db-write', () => ({
  scheduleDbWrite: (_name: string, task: () => Promise<unknown>) => task()
}))

type UpsertInput = Omit<UpsertLocalAiCliSessionInput, 'projectId'> & { projectId?: string | null }

function upsert(input: UpsertInput): Promise<StoredLocalAiCliSession> {
  return upsertLocalAiCliSession({ ...input, projectId: input.projectId ?? null })
}

describe('local AI CLI session pointer store', () => {
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'local-ai-cli-sessions-'))
    client = createClient({ url: `file:${join(tempDir, 'test.db')}` })
    db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder })
  })

  afterEach(async () => {
    client.close()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('bounds a Tuff-created title to the first nonblank line, in code points', async () => {
    const session = await upsert({
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-1',
      prompt: '\n\n   Project smoke title  \nPROMPT_BODY_CANARY\n'
    })
    expect(session.title).toBe('Project smoke title')

    const longTitle = await upsert({
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-long',
      prompt: '😀'.repeat(130)
    })
    expect(Array.from(longTitle.title)).toHaveLength(120)
    expect(longTitle.title).toBe('😀'.repeat(120))

    const blank = await upsert({
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-blank',
      prompt: '   \n\n'
    })
    expect(blank.title).toBe('')
  })

  it('reuses the opaque row id and first title when the same native triple is observed again', async () => {
    const first = await upsert({
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-keep',
      prompt: 'Original title\nBODY_ONE'
    })
    const second = await upsert({
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-keep',
      prompt: 'NEW_CANARY_TITLE\nBODY_TWO'
    })

    expect(second.id).toBe(first.id)
    expect(second.title).toBe('Original title')
    expect(second.title).not.toContain('NEW_CANARY_TITLE')
    expect(await listLocalAiCliSessions()).toHaveLength(1)
  })

  it('stores separate rows for one native id under another provider or project root', async () => {
    await upsert({
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'shared',
      prompt: 'a'
    })
    await upsert({
      provider: 'claude',
      projectRoot: '/projects/one',
      nativeSessionId: 'shared',
      prompt: 'b'
    })
    await upsert({
      provider: 'pi',
      projectRoot: '/projects/two',
      nativeSessionId: 'shared',
      prompt: 'c'
    })

    const sessions = await listLocalAiCliSessions()
    expect(sessions).toHaveLength(3)
    const ids = sessions.map((session) => session.id)
    expect(ids.filter((id, index) => ids.indexOf(id) === index)).toHaveLength(3)
  })

  it('keeps explicit state transitions and forgets only the pointer row', async () => {
    const created = await upsert({
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-state',
      prompt: 'state title'
    })
    expect(created.state).toBe('available')

    const missing = await markLocalAiCliSessionState(created.id, 'missing')
    expect(missing.state).toBe('missing')

    // A routine sighting updates the head and timestamps; it must not resurrect a missing pointer.
    const touched = await touchLocalAiCliSession(created.id, 'head-1')
    expect(touched.expectedHeadId).toBe('head-1')
    expect(touched.state).toBe('missing')

    await expect(markLocalAiCliSessionState('unknown-ref', 'missing')).rejects.toThrow(
      'LOCAL_AI_CLI_SESSION_NOT_FOUND'
    )

    expect(await forgetLocalAiCliSession(created.id)).toBe(true)
    expect(await forgetLocalAiCliSession(created.id)).toBe(false)
    expect(await getLocalAiCliSession(created.id)).toBeNull()
  })

  it('lists by project ownership and puts unowned pointers in Home', async () => {
    await client.execute({
      sql: `INSERT INTO projects (id, root_path, name, pinned, archived, created_at, updated_at, last_opened_at) VALUES ('project-filter', '/projects/filter', 'filter', 0, 0, 1, 1, 1)`
    })
    await upsert({
      projectId: 'project-filter',
      provider: 'pi',
      projectRoot: '/projects/filter',
      nativeSessionId: 'native-owned',
      prompt: 'owned'
    })
    await upsert({
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-home',
      prompt: 'home'
    })

    const owned = await listLocalAiCliSessions('project-filter')
    expect(owned.map((session) => session.projectId)).toEqual(['project-filter'])

    const home = await listLocalAiCliSessions(null)
    expect(home.map((session) => session.nativeSessionId)).toEqual(['native-home'])

    expect(await listLocalAiCliSessions()).toHaveLength(2)
  })

  it('binds a pointer to its conversation and hides it from the shell list', async () => {
    const bound = await upsert({
      conversationId: 'home-conversation-1',
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-bound',
      prompt: 'bound title'
    })
    const unbound = await upsert({
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-free',
      prompt: 'free title'
    })

    // Raw lookup by conversation is how the Pi provider recovers its own native id before a resume.
    const found = await getLocalAiCliSessionForConversation('home-conversation-1')
    expect(found?.id).toBe(bound.id)
    expect(found?.nativeSessionId).toBe('native-bound')
    expect(await getLocalAiCliSessionForConversation('home-conversation-2')).toBeNull()

    // The shell rows are pointers a user can open directly; a conversation-bound pointer is already
    // represented by its conversation, so listing it too would duplicate the row.
    const listed = await listLocalAiCliSessions()
    expect(listed.map((session) => session.id)).toEqual([unbound.id])
    expect((await listLocalAiCliSessions(null)).map((session) => session.id)).toEqual([unbound.id])
  })

  it('preserves an established conversation binding when a sighting omits it', async () => {
    const first = await upsert({
      conversationId: 'home-conversation-3',
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-keep-binding',
      prompt: 'title'
    })
    const refreshed = await upsert({
      provider: 'pi',
      projectRoot: '/projects/one',
      nativeSessionId: 'native-keep-binding',
      prompt: 'ignored title'
    })

    expect(refreshed.id).toBe(first.id)
    expect(refreshed.conversationId).toBe('home-conversation-3')
    expect((await getLocalAiCliSessionForConversation('home-conversation-3'))?.id).toBe(first.id)
  })

  it('marks adopted rows as discovered and only revives a missing pointer on rescan', async () => {
    await client.execute({
      sql: `INSERT INTO projects (id, root_path, name, pinned, archived, created_at, updated_at, last_opened_at) VALUES ('project-x', '/projects/x', 'x', 0, 0, 1, 1, 1)`
    })
    const candidate = {
      projectId: 'project-x',
      provider: 'pi' as const,
      projectRoot: '/projects/x',
      nativeSessionId: 'native-discovered',
      title: 'Discovered title',
      expectedHeadId: 'head-1',
      createdAt: 10,
      updatedAt: 20
    }

    const first = await upsertDiscoveredLocalAiCliSessions([candidate])
    expect(first.created).toBe(1)
    expect(first.sessions[0]).toMatchObject({
      origin: 'discovered',
      state: 'available',
      nativeSessionId: 'native-discovered',
      title: 'Discovered title',
      expectedHeadId: 'head-1'
    })
    const ref = first.sessions[0]!.id

    // A rescan reuses the opaque row, keeps the established title, and must not clear a conflict.
    await markLocalAiCliSessionState(ref, 'conflict')
    const rescanned = await upsertDiscoveredLocalAiCliSessions([candidate])
    expect(rescanned.created).toBe(0)
    expect(rescanned.sessions[0]!.id).toBe(ref)
    expect(rescanned.sessions[0]!.state).toBe('conflict')
    expect(rescanned.sessions[0]!.title).toBe('Discovered title')

    // Only `missing` is a state discovery is allowed to revive.
    await markLocalAiCliSessionState(ref, 'missing')
    const revived = await upsertDiscoveredLocalAiCliSessions([candidate])
    expect(revived.created).toBe(0)
    expect(revived.sessions[0]!.id).toBe(ref)
    expect(revived.sessions[0]!.state).toBe('available')

    expect(await listLocalAiCliSessions()).toHaveLength(1)
  })

  it('will not take over a Tuff-created pointer or its title during rescan', async () => {
    await client.execute({
      sql: `INSERT INTO projects (id, root_path, name, pinned, archived, created_at, updated_at, last_opened_at) VALUES ('project-y', '/projects/y', 'y', 0, 0, 1, 1, 1)`
    })
    const created = await upsert({
      projectId: 'project-y',
      provider: 'pi',
      projectRoot: '/projects/y',
      nativeSessionId: 'native-tuff',
      prompt: 'Tuff title'
    })

    const adopted = await upsertDiscoveredLocalAiCliSessions([
      {
        projectId: 'project-y',
        provider: 'pi',
        projectRoot: '/projects/y',
        nativeSessionId: 'native-tuff',
        title: 'Archive title',
        expectedHeadId: 'archive-head',
        createdAt: 1,
        updatedAt: 2
      }
    ])

    expect(adopted.created).toBe(0)
    expect(adopted.sessions[0]).toMatchObject({
      id: created.id,
      origin: 'tuff',
      title: 'Tuff title'
    })
  })

  it('rolls back the entire batch when one adopted candidate cannot be written', async () => {
    await client.execute({
      sql: `INSERT INTO projects (id, root_path, name, pinned, archived, created_at, updated_at, last_opened_at) VALUES ('project-z', '/projects/z', 'z', 0, 0, 1, 1, 1)`
    })
    const good = {
      projectId: 'project-z',
      provider: 'pi' as const,
      projectRoot: '/projects/z',
      nativeSessionId: 'native-good',
      title: 'good',
      expectedHeadId: null,
      createdAt: 1,
      updatedAt: 2
    }

    await expect(
      upsertDiscoveredLocalAiCliSessions([
        good,
        null as unknown as UpsertDiscoveredLocalAiCliSessionInput
      ])
    ).rejects.toThrow()

    // A partially committed batch would leave `native-good` behind.
    expect(await listLocalAiCliSessions()).toHaveLength(0)
  })

  it('persists and reads sessions for all newly supported ACP providers', async () => {
    for (const provider of ['antigravity', 'opencode', 'gemini', 'kiro', 'cursor'] as const) {
      const created = await upsert({
        provider,
        projectRoot: '/projects/acp',
        nativeSessionId: `${provider}-session-1`,
        prompt: `${provider} first prompt`
      })
      expect(created.provider).toBe(provider)
      expect((await getLocalAiCliSession(created.id))?.provider).toBe(provider)
    }

    const all = await listLocalAiCliSessions()
    expect(all.map((session) => session.provider).sort()).toEqual([
      'antigravity',
      'cursor',
      'gemini',
      'kiro',
      'opencode'
    ])
  })

  it('normalizes external CLI provider aliases and upserts/queries conversation-scoped sessions cleanly', async () => {
    expect(normalizeLocalAiCliProviderId('omp')).toBe('oh-my-pi')
    expect(normalizeLocalAiCliProviderId('omp-cli')).toBe('oh-my-pi')
    expect(normalizeLocalAiCliProviderId('oh-my-pi')).toBe('oh-my-pi')
    expect(normalizeLocalAiCliProviderId('claude-cli')).toBe('claude')
    expect(normalizeLocalAiCliProviderId('claude-code')).toBe('claude')
    expect(normalizeLocalAiCliProviderId('codex-cli')).toBe('codex')
    expect(normalizeLocalAiCliProviderId('cursor-agent')).toBe('cursor')
    expect(normalizeLocalAiCliProviderId('unknown-cli')).toBeNull()

    const ompSession = await upsertConversationExternalCliSession({
      conversationId: 'conv-omp-1',
      provider: 'omp',
      projectRoot: '/projects/repo',
      nativeSessionId: 'omp-native-1',
      title: 'Fix auth token refresh'
    })
    expect(ompSession.provider).toBe('oh-my-pi')
    expect(ompSession.conversationId).toBe('conv-omp-1')
    expect(ompSession.nativeSessionId).toBe('omp-native-1')

    // Provider-filtered lookup matches aliases and rejects mismatched providers.
    expect((await getExternalCliSessionForConversation('conv-omp-1', 'omp'))?.nativeSessionId).toBe(
      'omp-native-1'
    )
    expect(
      (await getExternalCliSessionForConversation('conv-omp-1', 'oh-my-pi'))?.nativeSessionId
    ).toBe('omp-native-1')
    expect(await getExternalCliSessionForConversation('conv-omp-1', 'codex')).toBeNull()

    // Rotating a conversation to a new nativeSessionId updates safely without UNIQUE conflicts.
    const rotated = await upsertConversationExternalCliSession({
      conversationId: 'conv-omp-1',
      provider: 'omp',
      projectRoot: '/projects/repo',
      nativeSessionId: 'omp-native-2',
      title: 'Ignored overwrite'
    })
    expect(rotated.id).toBe(ompSession.id)
    expect(rotated.nativeSessionId).toBe('omp-native-2')
    expect(rotated.title).toBe('Fix auth token refresh')

    // Rebinding to an already-existing native row detaches the previous conversation row cleanly.
    const existingClaude = await upsert({
      provider: 'claude',
      projectRoot: '/projects/repo',
      nativeSessionId: 'claude-existing-1',
      prompt: 'Claude existing'
    })
    const rebound = await upsertConversationExternalCliSession({
      conversationId: 'conv-omp-1',
      provider: 'claude',
      projectRoot: '/projects/repo',
      nativeSessionId: 'claude-existing-1'
    })
    expect(rebound.id).toBe(existingClaude.id)
    expect(rebound.conversationId).toBe('conv-omp-1')
    expect((await getExternalCliSessionForConversation('conv-omp-1', 'claude'))?.id).toBe(
      existingClaude.id
    )

    // Clearing a tuff-owned binding removes it cleanly.
    expect(await clearExternalCliSessionForConversation('conv-omp-1')).toBe(true)
    expect(await getExternalCliSessionForConversation('conv-omp-1')).toBeNull()
    expect(await clearExternalCliSessionForConversation('conv-omp-1')).toBe(false)
  })

  it('preserves per-provider native session pointers on one conversation once the composite index is active', async () => {
    // Migration 0060 replaces uniq_local_ai_cli_sessions_conversation with
    // composite UNIQUE(conversation_id, provider) WHERE conversation_id IS NOT NULL.
    const indexCheck = await client.execute(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'uniq_local_ai_cli_sessions_conv_provider'`
    )
    expect(indexCheck.rows).toHaveLength(1)

    const claude = await upsertConversationExternalCliSession({
      conversationId: 'conv-multi-cli',
      provider: 'claude',
      projectRoot: '/projects/repo',
      nativeSessionId: 'claude-sess-1',
      title: 'Claude thread'
    })
    const codex = await upsertConversationExternalCliSession({
      conversationId: 'conv-multi-cli',
      provider: 'codex',
      projectRoot: '/projects/repo',
      nativeSessionId: 'codex-thread-1',
      title: 'Codex thread'
    })
    const omp = await upsertConversationExternalCliSession({
      conversationId: 'conv-multi-cli',
      provider: 'omp',
      projectRoot: '/projects/repo',
      nativeSessionId: 'omp-sess-1',
      title: 'OMP thread'
    })

    // Switching CLIs on the same conversation keeps every provider pointer intact.
    expect((await getExternalCliSessionForConversation('conv-multi-cli', 'claude'))?.id).toBe(
      claude.id
    )
    expect((await getExternalCliSessionForConversation('conv-multi-cli', 'codex'))?.id).toBe(
      codex.id
    )
    expect((await getExternalCliSessionForConversation('conv-multi-cli', 'omp'))?.id).toBe(omp.id)
    expect(
      (await getLocalAiCliSessionForConversation('conv-multi-cli', 'codex'))?.nativeSessionId
    ).toBe('codex-thread-1')
    expect(
      (await listLocalAiCliSessionsForConversation('conv-multi-cli')).map((s) => s.provider).sort()
    ).toEqual(['claude', 'codex', 'oh-my-pi'])

    // Rotating one provider only rotates that provider's row without touching the others.
    const rotatedCodex = await upsertConversationExternalCliSession({
      conversationId: 'conv-multi-cli',
      provider: 'codex',
      projectRoot: '/projects/repo',
      nativeSessionId: 'codex-thread-2',
      title: 'Should keep original title'
    })
    expect(rotatedCodex.id).toBe(codex.id)
    expect(rotatedCodex.nativeSessionId).toBe('codex-thread-2')
    expect(
      (await getExternalCliSessionForConversation('conv-multi-cli', 'claude'))?.nativeSessionId
    ).toBe('claude-sess-1')
    expect(
      (await getExternalCliSessionForConversation('conv-multi-cli', 'omp'))?.nativeSessionId
    ).toBe('omp-sess-1')

    // Backwards-compatible lookup omitting provider still returns a valid pointer.
    expect(await getLocalAiCliSessionForConversation('conv-multi-cli')).not.toBeNull()

    // Provider-scoped clear removes only that provider; full clear removes the remaining ones.
    expect(await clearExternalCliSessionForConversation('conv-multi-cli', 'codex')).toBe(true)
    expect(await getExternalCliSessionForConversation('conv-multi-cli', 'codex')).toBeNull()
    expect((await getExternalCliSessionForConversation('conv-multi-cli', 'claude'))?.id).toBe(
      claude.id
    )
    expect((await getExternalCliSessionForConversation('conv-multi-cli', 'omp'))?.id).toBe(omp.id)

    expect(await clearExternalCliSessionForConversation('conv-multi-cli')).toBe(true)
    expect(await listLocalAiCliSessionsForConversation('conv-multi-cli')).toEqual([])
    expect(await clearExternalCliSessionForConversation('conv-multi-cli')).toBe(false)
  })

  it('persists syncedThroughMessageSeq independently per provider, preserves when omitted, and resets on native rotation', async () => {
    const claude = await upsertConversationExternalCliSession({
      conversationId: 'conv-watermark',
      provider: 'claude',
      projectRoot: '/projects/repo',
      nativeSessionId: 'claude-wm-1',
      title: 'Claude turn 1',
      syncedThroughMessageSeq: 1
    })
    expect(claude.syncedThroughMessageSeq).toBe(1)

    const codex = await upsertConversationExternalCliSession({
      conversationId: 'conv-watermark',
      provider: 'codex',
      projectRoot: '/projects/repo',
      nativeSessionId: 'codex-wm-1',
      title: 'Codex turn 2',
      syncedThroughMessageSeq: 3
    })
    expect(codex.syncedThroughMessageSeq).toBe(3)

    // Omitting syncedThroughMessageSeq on same native session preserves prior watermark (e.g. failed/cancelled turn).
    const untouchedClaude = await upsertConversationExternalCliSession({
      conversationId: 'conv-watermark',
      provider: 'claude',
      projectRoot: '/projects/repo',
      nativeSessionId: 'claude-wm-1',
      title: 'Cancelled turn'
    })
    expect(untouchedClaude.syncedThroughMessageSeq).toBe(1)

    // Explicit update advances Claude watermark without touching Codex.
    const advancedClaude = await upsertConversationExternalCliSession({
      conversationId: 'conv-watermark',
      provider: 'claude',
      projectRoot: '/projects/repo',
      nativeSessionId: 'claude-wm-1',
      title: 'Claude turn 3',
      syncedThroughMessageSeq: 5
    })
    expect(advancedClaude.syncedThroughMessageSeq).toBe(5)
    expect(
      (await getExternalCliSessionForConversation('conv-watermark', 'codex'))
        ?.syncedThroughMessageSeq
    ).toBe(3)

    // Rotating to a brand-new nativeSessionId without a new watermark resets it to null.
    const rotated = await upsertConversationExternalCliSession({
      conversationId: 'conv-watermark',
      provider: 'claude',
      projectRoot: '/projects/repo',
      nativeSessionId: 'claude-wm-fresh-2',
      title: 'Fresh context'
    })
    expect(rotated.syncedThroughMessageSeq).toBeNull()
  })
})
