import type { Client } from '@libsql/client'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionOrchestrationErrorCode } from '@talex-touch/utils/types/session-orchestration'
import { TurnQueue } from '@talex-touch/pi-desktop-reuse/turn-queue'
import * as schema from '../../db/schema'
import { OrchestrationBudgetGuard } from './budget-guard'
import type { OrchestrationCallerContext } from './errors'
import { HumanInboxService } from './human-inbox-service'

function humanCaller(
  permissionCeiling: OrchestrationCallerContext['permissionCeiling'] = 'workspace-write'
): OrchestrationCallerContext {
  return { kind: 'human', permissionCeiling, hopDepth: 0, environmentId: 'local' }
}

function sessionCaller(params: {
  sessionId: string
  permissionCeiling: OrchestrationCallerContext['permissionCeiling']
  hopDepth: number
  environmentId: string
}): OrchestrationCallerContext {
  return { kind: 'session', ...params }
}
import { createDefaultSessionExecutionAdapter, SessionBusService } from './session-bus-service'
import { SessionOrchestrationStore } from './session-orchestration-store'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

describe('Batch 2 orchestration loops (L001–L006)', () => {
  let directory: string
  let client: Client | undefined
  let nowMs = 1_750_000_000_000
  let store: SessionOrchestrationStore
  let budgetGuard: OrchestrationBudgetGuard
  let humanInbox: HumanInboxService
  let bus: SessionBusService
  let db: ReturnType<typeof drizzle<typeof schema>>

  beforeEach(async () => {
    nowMs = 1_750_000_000_000
    directory = await mkdtemp(join(tmpdir(), 'tuff-orch-batch2-'))
    client = createClient({ url: `file:${join(directory, 'batch2.sqlite')}` })
    db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder: MIGRATIONS })
    await client.execute('PRAGMA foreign_keys = ON')

    const clock = { now: () => nowMs }
    store = new SessionOrchestrationStore({
      getDb: () => db as never,
      scheduleWrite: async (_label, op) => await op(),
      clock
    })
    budgetGuard = new OrchestrationBudgetGuard()
    humanInbox = new HumanInboxService({ store })
    bus = new SessionBusService({
      store,
      budgetGuard,
      humanInbox,
      adapter: createDefaultSessionExecutionAdapter(store),
      clock,
      scratchBaseDir: join(directory, 'scratch'),
      getSecrets: () => ['SUPER_SECRET_TOKEN_XYZ']
    })
  })

  afterEach(async () => {
    client?.close()
    client = undefined
    if (directory) {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('L001: TurnQueue moveBefore + MCP queueSession list/read/edit/cancel/reorder/promote_to_steer with CAS & redaction', async () => {
    // Direct TurnQueue.moveBefore verification
    const records: Array<{
      id: string
      sessionId: string
      content: string
      inputHash: string
      createdAt: number
      payload: unknown
    }> = []
    const tq = new TurnQueue(
      {
        listAll: async () => [...records],
        push: async (r) => {
          records.push(r)
        },
        remove: async (id) => {
          const i = records.findIndex((r) => r.id === id)
          if (i === -1) return false
          records.splice(i, 1)
          return true
        }
      },
      10
    )
    await tq.push({
      id: 'q1',
      sessionId: 's',
      content: 'one',
      inputHash: '1',
      createdAt: 1,
      payload: {}
    })
    await tq.push({
      id: 'q2',
      sessionId: 's',
      content: 'two',
      inputHash: '2',
      createdAt: 2,
      payload: {}
    })
    await tq.push({
      id: 'q3',
      sessionId: 's',
      content: 'three',
      inputHash: '3',
      createdAt: 3,
      payload: {}
    })
    expect(await tq.moveBefore('s', 'q3', 'q1')).toBe(true)
    expect(tq.list('s').map((r) => r.id)).toEqual(['q3', 'q1', 'q2'])
    expect(await tq.moveBefore('s', 'q3', null)).toBe(true)
    expect(tq.list('s').map((r) => r.id)).toEqual(['q1', 'q2', 'q3'])

    const human = humanCaller('workspace-write')
    const spawned = await bus.spawnSession(human, {
      title: 'Queue target',
      executorProfileId: 'default-pi',
      initialPrompt: 'Initial running turn'
    })
    const sid = spawned.sessionId
    const qA = await bus.sendSession(human, {
      sessionId: sid,
      message: 'First queued with SUPER_SECRET_TOKEN_XYZ',
      mode: 'queue'
    })
    const qB = await bus.sendSession(human, {
      sessionId: sid,
      message: 'Second queued',
      mode: 'queue'
    })
    const qC = await bus.sendSession(human, {
      sessionId: sid,
      message: 'Third queued',
      mode: 'queue'
    })

    const listed = await bus.queueSession(human, { sessionId: sid, action: 'list' })
    expect(listed.items?.map((i) => i.id)).toEqual([qA.queueId, qB.queueId, qC.queueId])
    expect(listed.items?.[0]?.textPreview).not.toContain('SUPER_SECRET_TOKEN_XYZ')

    // Read redacts secrets and caps at 16,000 chars
    const readA = await bus.queueSession(human, {
      sessionId: sid,
      action: 'read',
      queuedRunId: qA.queueId!
    })
    expect(readA.item?.text).not.toContain('SUPER_SECRET_TOKEN_XYZ')

    // Edit & Reorder
    await bus.queueSession(human, {
      sessionId: sid,
      action: 'edit',
      queuedRunId: qB.queueId!,
      text: 'Edited second'
    })
    const reordered = await bus.queueSession(human, {
      sessionId: sid,
      action: 'reorder',
      queuedRunId: qC.queueId!,
      beforeRunId: qA.queueId!
    })
    expect(reordered.items?.map((i) => i.id)).toEqual([qC.queueId, qA.queueId, qB.queueId])

    // Promote to steer removes item atomically and steers active run
    const promoted = await bus.queueSession(human, {
      sessionId: sid,
      action: 'promote_to_steer',
      queuedRunId: qC.queueId!,
      targetRunId: spawned.session.activeRunId!
    })
    expect(promoted.promotedToRunId).toBe(spawned.session.activeRunId)

    // Subsequent edit on already-promoted item MUST fail closed with QUEUE_ITEM_ALREADY_DISPATCHED
    await expect(
      bus.queueSession(human, {
        sessionId: sid,
        action: 'edit',
        queuedRunId: qC.queueId!,
        text: 'Too late'
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.QueueItemAlreadyDispatched })

    // Cancel remaining item
    const cancelled = await bus.queueSession(human, {
      sessionId: sid,
      action: 'cancel',
      queuedRunId: qA.queueId!
    })
    expect(cancelled.cancelled).toBe(true)

    // Lower-permission caller rejected
    const lowCaller = sessionCaller({
      sessionId: 'sess-low',
      permissionCeiling: 'read-only',
      hopDepth: 0,
      environmentId: 'local'
    })
    await expect(
      bus.queueSession(lowCaller, { sessionId: sid, action: 'list' })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.PermissionEscalationForbidden })
  })

  it('L002: createThreads atomic batch pre-validation, idempotency, and scratch sandbox isolation', async () => {
    const human = humanCaller('workspace-write')

    // Partial failure in batch must create ZERO sessions atomically
    await expect(
      bus.createThreads(human, {
        threads: [
          { title: 'Good thread', executorProfileId: 'default-pi' },
          { title: 'Bad escalation', executorProfileId: 'default-pi', permissionMode: 'full' }
        ]
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.PermissionEscalationForbidden })

    const afterFail = await bus.listSessions(human, { allProjects: true, includeSubagents: true })
    expect(afterFail.sessions).toHaveLength(0)

    // Scratch conflicts with projectId or worktree
    await expect(
      bus.spawnSession(human, {
        title: 'Invalid scratch',
        executorProfileId: 'default-pi',
        scratch: true,
        worktree: true
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.ScratchWorkspaceConflict })

    // Valid batch with scratch + clientRequestId idempotency
    const created = await bus.createThreads(human, {
      clientRequestId: 'batch-req-1',
      threads: [
        { title: 'Branch A', executorProfileId: 'default-pi', scratch: true },
        { title: 'Branch B', executorProfileId: 'profile:cli:codex', scratch: true }
      ]
    })
    expect(created.deduplicated).toBe(false)
    expect(created.sessions).toHaveLength(2)
    expect(created.sessions[0]?.scratchDir).toBeTruthy()
    expect(existsSync(created.sessions[0]!.scratchDir!)).toBe(true)

    const replay = await bus.createThreads(human, {
      clientRequestId: 'batch-req-1',
      threads: [
        { title: 'Branch A', executorProfileId: 'default-pi', scratch: true },
        { title: 'Branch B', executorProfileId: 'profile:cli:codex', scratch: true }
      ]
    })
    expect(replay.deduplicated).toBe(true)
    expect(replay.sessions.map((s) => s.sessionId)).toEqual(
      created.sessions.map((s) => s.sessionId)
    )
  })

  it('L003: interruptSession idempotency, runId match guard, and honest stopWorkflow handling', async () => {
    const human = humanCaller('workspace-write')
    const idle = await bus.spawnSession(human, {
      title: 'Idle session',
      executorProfileId: 'default-pi'
    })
    const idleInterrupt = await bus.interruptSession(human, { sessionId: idle.sessionId })
    expect(idleInterrupt).toMatchObject({
      interrupted: false,
      state: 'idle',
      warmPoolPreserved: true
    })

    const running = await bus.spawnSession(human, {
      title: 'Running session',
      executorProfileId: 'default-pi',
      initialPrompt: 'Long task'
    })
    // Wrong runId must NOT interrupt active run
    const wrongRun = await bus.interruptSession(human, {
      sessionId: running.sessionId,
      runId: 'run-does-not-match'
    })
    expect(wrongRun.interrupted).toBe(false)

    // Matching runId cleanly transitions to idle preserving warm pool
    const matched = await bus.interruptSession(human, {
      sessionId: running.sessionId,
      runId: running.session.activeRunId!
    })
    expect(matched).toMatchObject({
      interrupted: true,
      state: 'idle',
      warmPoolPreserved: true
    })

    // stopWorkflow on unsupported driver fails closed without disturbing parent
    await expect(
      bus.stopWorkflow(human, { sessionId: running.sessionId, subagentId: 'sub-1' })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.WorkflowStopUnsupported })

    // When adapter supports stopWorkflow, stops targeted subagent without interrupting parent
    const adapterWithWorkflow = {
      ...createDefaultSessionExecutionAdapter(store),
      stopWorkflow: vi.fn(async () => true)
    }
    bus.setAdapter(adapterWithWorkflow)
    const stopped = await bus.stopWorkflow(human, {
      sessionId: running.sessionId,
      subagentId: 'sub-42'
    })
    expect(stopped).toEqual({
      sessionId: running.sessionId,
      subagentId: 'sub-42',
      stopped: true,
      parentSessionInterrupted: false
    })
  })

  it('L004: 9-action organizeSession with deferred settle, 0-Hz lazy snooze expiry, filters, and updateSession', async () => {
    const human = humanCaller('workspace-write')
    const active = await bus.spawnSession(human, {
      title: 'Initial rough title',
      executorProfileId: 'default-pi',
      initialPrompt: 'Build responsive orchestration dashboard'
    })

    // Pin + mark unread
    const pinned = await bus.organizeSession(human, { sessionId: active.sessionId, action: 'pin' })
    expect(pinned.pinned).toBe(true)
    const unread = await bus.organizeSession(human, {
      sessionId: active.sessionId,
      action: 'mark_unread'
    })
    expect(unread.unread).toBe(true)

    // Calling settle while working defers until clean turn end
    const deferred = await bus.organizeSession(human, {
      sessionId: active.sessionId,
      action: 'settle'
    })
    expect(deferred.settled).toBe(false)
    expect(deferred.pendingSettleOnTurnEnd).toBe(true)

    // If turn fails, deferred settle MUST keep session active
    await bus.finalizeTurnOrganization(active.sessionId, { failed: true, hasQueuedInput: false })
    let afterFail = await store.getSessionRecord(active.sessionId)
    expect(afterFail?.settled).toBe(false)
    expect(afterFail?.pendingSettleOnTurnEnd).toBe(false)

    // Re-request settle and complete cleanly -> transitions to settled: true
    await bus.organizeSession(human, { sessionId: active.sessionId, action: 'settle' })
    await bus.finalizeTurnOrganization(active.sessionId, { failed: false, hasQueuedInput: false })
    afterFail = await store.getSessionRecord(active.sessionId)
    expect(afterFail?.settled).toBe(true)

    // Snooze for 60s and verify lazy 0-Hz expiry when clock advances
    const snoozed = await bus.organizeSession(human, {
      sessionId: active.sessionId,
      action: 'snooze',
      snoozedUntil: nowMs + 60_000
    })
    expect(snoozed.snoozedUntil).toBe(nowMs + 60_000)

    const onlySnoozed = await bus.listSessions(human, {
      allProjects: true,
      includeSubagents: true,
      snoozed: true
    })
    expect(onlySnoozed.sessions.map((s) => s.sessionId)).toEqual([active.sessionId])

    // Advance virtual clock past snoozedUntil -> lazily no longer snoozed with zero timers!
    nowMs += 61_000
    const afterExpiry = await bus.listSessions(human, {
      allProjects: true,
      includeSubagents: true,
      snoozed: true
    })
    expect(afterExpiry.sessions).toHaveLength(0)

    // Archive hides session by default unless includeArchived: true
    await bus.organizeSession(human, { sessionId: active.sessionId, action: 'archive' })
    expect(
      (await bus.listSessions(human, { allProjects: true, includeSubagents: true })).sessions
    ).toHaveLength(0)
    expect(
      (
        await bus.listSessions(human, {
          allProjects: true,
          includeSubagents: true,
          includeArchived: true
        })
      ).sessions
    ).toHaveLength(1)

    // Rename & regenerate_title
    const renamed = await bus.updateSession(human, {
      sessionId: active.sessionId,
      action: 'rename',
      title: 'Renamed Thread'
    })
    expect(renamed.title).toBe('Renamed Thread')

    const regenerated = await bus.updateSession(human, {
      sessionId: active.sessionId,
      action: 'regenerate_title'
    })
    expect(regenerated.title).toContain('Build responsive orchestration dashboard')
  })

  it('L005: transferSession sourcePoint (latest_stable/run/checkpoint) + persistent status lineage', async () => {
    const human = humanCaller('workspace-write')
    const src = await bus.spawnSession(human, {
      title: 'Source thread',
      executorProfileId: 'default-pi'
    })
    await store.appendConversationMessage(src.sessionId, {
      id: 'u1',
      role: 'user',
      content: 'Step 1',
      status: 'complete',
      meta: { runId: 'run-A' }
    })
    await store.appendConversationMessage(src.sessionId, {
      id: 'a1',
      role: 'assistant',
      content: 'Done step 1',
      status: 'complete',
      meta: { runId: 'run-A' }
    })
    await store.appendConversationMessage(src.sessionId, {
      id: 'u2',
      role: 'user',
      content: 'Step 2',
      status: 'complete',
      meta: { runId: 'run-B' }
    })
    await store.appendConversationMessage(src.sessionId, {
      id: 'a2',
      role: 'assistant',
      content: 'Still streaming...',
      status: 'streaming',
      meta: { runId: 'run-B' }
    })

    // Fork at latest_stable skips the streaming message and stops at a1 (seq 1)
    const forked = await bus.transferSession(human, {
      action: 'fork',
      sourceSessionId: src.sessionId,
      sourcePoint: { type: 'latest_stable' },
      title: 'Stable Fork'
    })
    expect(forked.transferredMessageCount).toBe(2)
    expect(forked.resolvedCheckpointSeq).toBe(1)
    expect(forked.transferId).toBeTruthy()

    // Fork at specific run anchor
    const runFork = await bus.transferSession(human, {
      action: 'fork',
      sourceSessionId: src.sessionId,
      sourcePoint: { type: 'run', runId: 'run-A' }
    })
    expect(runFork.transferredMessageCount).toBe(2)

    // Merge back records transfer lineage
    await bus.transferSession(human, {
      action: 'merge_back',
      sourceSessionId: forked.targetSessionId,
      targetSessionId: src.sessionId,
      summary: 'Merged experiment'
    })

    // Query status lineage from SQLite
    const status = await bus.transferSession(human, {
      action: 'status',
      sourceSessionId: src.sessionId
    })
    expect(status.transfers?.length).toBe(3)
    expect(status.transfers?.map((t) => t.action)).toEqual(
      expect.arrayContaining(['fork', 'merge_back'])
    )
  })

  it('L006: sendAttachments enforces registered IDs, rejects raw paths, and honestly degrades for non-vision CLIs', async () => {
    const human = humanCaller('workspace-write')
    const visionSession = await bus.spawnSession(human, {
      title: 'Vision Worker',
      executorProfileId: 'default-pi'
    })
    const codexSession = await bus.spawnSession(human, {
      title: 'Codex Worker',
      executorProfileId: 'profile:cli:codex'
    })

    // Reject arbitrary disk paths (path smuggling guard)
    await expect(
      bus.sendAttachments(human, {
        sessionId: visionSession.sessionId,
        attachments: [{ id: '/etc/passwd', source: 'conversation_attachment' }]
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.AttachmentInvalid })

    // Seed a real registered conversation_attachment (PNG) and orchestration_artifact
    await db.insert(schema.conversationAttachments).values({
      id: 'att-img-1',
      conversationId: visionSession.sessionId,
      relativePath: 'att-img-1.png',
      mimeType: 'image/png',
      name: 'screenshot.png',
      size: 2048,
      createdAt: nowMs
    })
    await store.insertArtifact({
      id: 'art-log-1',
      sessionId: visionSession.sessionId,
      taskId: null,
      kind: 'log',
      title: 'build.log',
      relativePath: 'abc.txt',
      byteSize: 512,
      sha256: 'deadbeef',
      createdAt: nowMs,
      expiresAt: null
    })

    // Vision-capable Pi receives image without degradation
    const sentVision = await bus.sendAttachments(human, {
      sessionId: visionSession.sessionId,
      message: 'Inspect screenshot',
      attachments: [
        { id: 'att-img-1', source: 'conversation_attachment' },
        { id: 'art-log-1', source: 'orchestration_artifact', pastedText: true }
      ]
    })
    expect(sentVision.accepted).toBe(true)
    expect(sentVision.attachmentCount).toBe(2)
    expect(sentVision.degradedToTextRefs).toBe(false)

    // Non-vision Codex degrades honestly to text reference
    const sentCodex = await bus.sendAttachments(human, {
      sessionId: codexSession.sessionId,
      message: 'Review issue',
      attachments: [{ id: 'att-img-1', source: 'conversation_attachment' }]
    })
    expect(sentCodex.accepted).toBe(true)
    expect(sentCodex.degradedToTextRefs).toBe(true)
  })
})
