import type { Client } from '@libsql/client'
import type { MainDatabase } from '../../db/db-write'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import { SessionOrchestrationErrorCode } from '@talex-touch/utils/types/session-orchestration'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false }
}))

import * as schema from '../../db/schema'
import { SessionOrchestrationError } from './errors'
import { SessionOrchestrationStore } from './session-orchestration-store'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

describe('SessionOrchestrationStore (real libSQL 0060)', () => {
  let tmpDir: string
  let client: Client
  let db: MainDatabase
  let clockMs: number
  let writeLabels: string[]
  let store: SessionOrchestrationStore

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'tuff-orch-store-'))
    client = createClient({ url: `file:${join(tmpDir, 'orch.sqlite')}` })
    db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder: MIGRATIONS })
    await client.execute('PRAGMA foreign_keys = ON')

    clockMs = 1_790_000_000_000
    writeLabels = []
    store = new SessionOrchestrationStore({
      getDb: () => db,
      scheduleWrite: async (label, op) => {
        writeLabels.push(label)
        return await op()
      },
      clock: { now: () => clockMs },
      getSecrets: () => ['top-secret-vault-value-9999']
    })
  })

  afterEach(async () => {
    client.close()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('persists tasks with (parentSessionId, clientRequestId) idempotency and routes all writes through scheduleWrite', async () => {
    const first = await store.createTask({
      runGroupId: 'rg-1',
      parentSessionId: 'sess-lead',
      objective: 'Implement cache layer',
      executorProfileId: 'profile:cli:claude',
      dependsOn: [],
      clientRequestId: 'req-alpha'
    })
    expect(first.deduplicated).toBe(false)
    expect(first.task.status).toBe('pending')

    // Duplicate (parentSessionId, clientRequestId) returns identical existing task idempotently.
    const dup = await store.createTask({
      runGroupId: 'rg-1',
      parentSessionId: 'sess-lead',
      objective: 'Should be ignored duplicate',
      executorProfileId: 'profile:cli:codex',
      clientRequestId: 'req-alpha'
    })
    expect(dup.deduplicated).toBe(true)
    expect(dup.task.id).toBe(first.task.id)
    expect(dup.task.objective).toBe('Implement cache layer')

    // Same clientRequestId under a different parent creates a distinct task.
    const otherParent = await store.createTask({
      runGroupId: 'rg-1',
      parentSessionId: 'sess-other',
      objective: 'Independent parent task',
      executorProfileId: 'default-pi',
      clientRequestId: 'req-alpha'
    })
    expect(otherParent.deduplicated).toBe(false)
    expect(otherParent.task.id).not.toBe(first.task.id)

    // Update task redacts secrets from BOTH summary and structuredOutput before persisting.
    clockMs += 1000
    const updated = await store.updateTask(first.task.id, {
      status: 'completed',
      summary: 'Finished with key top-secret-vault-value-9999',
      structuredOutput: {
        approved: true,
        notes: 'Leaked token top-secret-vault-value-9999'
      },
      artifactIds: ['art_1'],
      completedAt: clockMs
    })
    expect(updated?.status).toBe('completed')
    expect(updated?.summary).not.toContain('top-secret-vault-value-9999')
    expect(updated?.summary).toContain('[REDACTED]')
    expect(updated?.structuredOutput).toEqual({
      approved: true,
      notes: 'Leaked token [REDACTED]'
    })
    expect(JSON.stringify(updated?.structuredOutput)).not.toContain('top-secret-vault-value-9999')
    expect(updated?.artifactIds).toEqual(['art_1'])

    // Every mutation went through scheduleWrite.
    expect(writeLabels).toEqual([
      'session-orchestration:create-task',
      'session-orchestration:create-task',
      'session-orchestration:create-task',
      'session-orchestration:update-task'
    ])
  })

  it('enforces atomic active claim_repo_branch conflict on orchestration_board_items and releases on completion/cancellation', async () => {
    const claimA = await store.upsertBoardItem({
      scopeId: 'scope-1',
      key: 'card-a',
      status: 'in_progress',
      summary: 'Working on cache using top-secret-vault-value-9999',
      ownerSessionId: 'sess-a',
      claimRepoBranch: 'repo-main:feat/cache',
      unblocks: ['card-b'],
      artifactIds: ['art_a']
    })
    expect(claimA.ok).toBe(true)
    expect(claimA.item?.summary).toContain('[REDACTED]')
    expect(claimA.item?.summary).not.toContain('top-secret-vault-value-9999')

    // Second card attempting same active repo:branch fails closed with conflict metadata.
    const conflictResult = await store.upsertBoardItem({
      scopeId: 'scope-1',
      key: 'card-b',
      status: 'open',
      summary: 'Attempt takeover',
      ownerSessionId: 'sess-b',
      claimRepoBranch: 'repo-main:feat/cache'
    })
    expect(conflictResult.ok).toBe(false)
    expect(conflictResult.conflict).toEqual({
      existingScopeId: 'scope-1',
      existingKey: 'card-a',
      existingOwnerSessionId: 'sess-a',
      claimRepoBranch: 'repo-main:feat/cache'
    })

    // With throwOnConflict enabled, throws canonical BOARD_CLAIM_CONFLICT error.
    await expect(
      store.upsertBoardItem(
        {
          scopeId: 'scope-2',
          key: 'card-c',
          status: 'blocked',
          summary: 'Cross-scope conflict',
          ownerSessionId: 'sess-c',
          claimRepoBranch: 'repo-main:feat/cache'
        },
        { throwOnConflict: true }
      )
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.BoardClaimConflict
    })

    // Same card updating its own claim stays valid.
    const selfUpdate = await store.upsertBoardItem({
      scopeId: 'scope-1',
      key: 'card-a',
      status: 'in_progress',
      summary: 'Updated progress',
      ownerSessionId: 'sess-a',
      claimRepoBranch: 'repo-main:feat/cache'
    })
    expect(selfUpdate.ok).toBe(true)

    // Completing card-a releases the active claim so card-b acquires it atomically.
    const completedA = await store.upsertBoardItem({
      scopeId: 'scope-1',
      key: 'card-a',
      status: 'completed',
      summary: 'Done',
      ownerSessionId: 'sess-a',
      claimRepoBranch: 'repo-main:feat/cache'
    })
    expect(completedA.ok).toBe(true)

    const acquiredB = await store.upsertBoardItem({
      scopeId: 'scope-1',
      key: 'card-b',
      status: 'in_progress',
      summary: 'Now active',
      ownerSessionId: 'sess-b',
      claimRepoBranch: 'repo-main:feat/cache'
    })
    expect(acquiredB.ok).toBe(true)
    expect(acquiredB.item?.ownerSessionId).toBe('sess-b')
  })

  it('persists conversation_workspaces orchestration columns with strict settings_json and zero cloud sync dirty state', async () => {
    const created = await store.ensureSessionRecord({
      sessionId: 'sess-worker-1',
      title: 'Claude Refactor Worker',
      role: 'worker',
      parentSessionId: 'sess-lead',
      rootRunGroupId: 'rg-42',
      executorProfileId: 'profile:cli:claude',
      executorKind: 'claude',
      model: 'claude-sonnet-4',
      permissionCeiling: 'workspace-write',
      worktreeId: 'wt-123',
      environmentId: 'local',
      state: 'working'
    })

    expect(created).toMatchObject({
      sessionId: 'sess-worker-1',
      title: 'Claude Refactor Worker',
      role: 'worker',
      parentSessionId: 'sess-lead',
      rootRunGroupId: 'rg-42',
      executorProfileId: 'profile:cli:claude',
      executorKind: 'claude',
      model: 'claude-sonnet-4',
      permissionCeiling: 'workspace-write',
      worktreeId: 'wt-123',
      environmentId: 'local',
      state: 'working'
    })

    // Verify raw settings_json strictly only contains allowed ConversationWorkspaceSettings fields.
    const rawWs = await db
      .select()
      .from(schema.conversationWorkspaces)
      .where(eq(schema.conversationWorkspaces.conversationId, 'sess-worker-1'))
      .limit(1)
    const parsedSettings = JSON.parse(rawWs[0]!.settingsJson) as Record<string, unknown>
    expect(Object.keys(parsedSettings).sort()).toEqual(['mode', 'model', 'profileId'])
    // Canonical ConversationWorkspaceStatus only: never 'working' / 'waiting_human' / 'completed'.
    expect(rawWs[0]!.status).toBe('running')

    // Verify Local-Only boundary: orchestration store NEVER writes to conversation_sync_state.
    const syncRows = await db.select().from(schema.conversationSyncState)
    expect(syncRows).toHaveLength(0)

    // Verify atomic CAS resolve on inbox prevents double resolution.
    const inboxItem = await store.createInboxItem({
      sessionId: 'sess-worker-1',
      kind: 'human_question',
      payload: { question: 'Ship?', target: 'human', blocking: true }
    })
    const firstResolve = await store.resolveInboxItem(inboxItem.id, 'answered', {
      text: 'Yes',
      answeredBy: 'human'
    })
    expect(firstResolve.updated).toBe(true)

    const secondResolve = await store.resolveInboxItem(inboxItem.id, 'withdrawn', null)
    expect(secondResolve.updated).toBe(false)
    expect(secondResolve.item?.status).toBe('answered')
  })

  it('never writes non-canonical status strings and preserves Workspace status/runId while activeTurnId is owned', async () => {
    await store.ensureSessionRecord({
      sessionId: 'sess-ws-owned',
      title: 'Workspace Owned Session',
      role: 'worker',
      executorProfileId: 'default-pi',
      executorKind: 'pi-core',
      permissionCeiling: 'workspace-write',
      state: 'waiting_human'
    })

    const [afterWaiting] = await db
      .select()
      .from(schema.conversationWorkspaces)
      .where(eq(schema.conversationWorkspaces.conversationId, 'sess-ws-owned'))
      .limit(1)
    expect(afterWaiting?.status).toBe('pending_approval')

    // Simulate ConversationWorkspaceService admitting an active turn with its own runId.
    await db
      .update(schema.conversationWorkspaces)
      .set({
        status: 'running',
        activeTurnId: 'turn-live-1',
        runId: 'ws-run-live-1'
      })
      .where(eq(schema.conversationWorkspaces.conversationId, 'sess-ws-owned'))

    // Orchestration store updates metadata, but MUST NOT overwrite status or runId while activeTurnId !== null.
    await store.updateSessionMetadata('sess-ws-owned', {
      state: 'waiting_human',
      activeRunId: 'orch-clobber-attempt',
      worktreeId: 'wt-999'
    })
    await store.ensureSessionRecord({
      sessionId: 'sess-ws-owned',
      title: 'Workspace Owned Session Renamed',
      role: 'worker',
      executorProfileId: 'default-pi',
      executorKind: 'pi-core',
      permissionCeiling: 'read-only',
      state: 'idle',
      activeRunId: null
    })

    const [whileActive] = await db
      .select()
      .from(schema.conversationWorkspaces)
      .where(eq(schema.conversationWorkspaces.conversationId, 'sess-ws-owned'))
      .limit(1)
    expect(whileActive?.status).toBe('running')
    expect(whileActive?.activeTurnId).toBe('turn-live-1')
    expect(whileActive?.runId).toBe('ws-run-live-1')
    expect(whileActive?.worktreeId).toBe('wt-999')
    expect(whileActive?.permissionCeiling).toBe('read-only')

    // Once activeTurnId is released, idle orchestration updates map cleanly to canonical statuses.
    await db
      .update(schema.conversationWorkspaces)
      .set({ activeTurnId: null })
      .where(eq(schema.conversationWorkspaces.conversationId, 'sess-ws-owned'))
    await store.updateSessionMetadata('sess-ws-owned', {
      state: 'completed',
      activeRunId: null
    })
    const [afterComplete] = await db
      .select()
      .from(schema.conversationWorkspaces)
      .where(eq(schema.conversationWorkspaces.conversationId, 'sess-ws-owned'))
      .limit(1)
    expect(afterComplete?.status).toBe('idle')
    expect(afterComplete?.runId).toBeNull()
  })

  it('rejects empty board scopeId/key with InvalidInput', async () => {
    await expect(
      store.upsertBoardItem({
        scopeId: '   ',
        key: 'k',
        status: 'open',
        summary: 'bad'
      })
    ).rejects.toBeInstanceOf(SessionOrchestrationError)
  })
})
