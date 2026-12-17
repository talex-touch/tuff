import type { Client } from '@libsql/client'
import type { MainDatabase } from '../../db/db-write'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import { SessionOrchestrationErrorCode } from '@talex-touch/utils/types/session-orchestration'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false }
}))

import * as schema from '../../db/schema'
import { ToolConfirmationUnavailableError } from '../tool-gateway/gateway-server'
import { createHostHumanCaller, type OrchestrationCallerContext } from './errors'
import { HumanInboxService } from './human-inbox-service'
import { SessionOrchestrationStore } from './session-orchestration-store'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

describe('HumanInboxService', () => {
  let tmpDir: string
  let client: Client
  let db: MainDatabase
  let store: SessionOrchestrationStore
  let inbox: HumanInboxService
  let waitingHumanTaskIds: string[]
  let parentWakeupItemIds: string[]
  let resumedQuestionIds: string[]

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'tuff-orch-inbox-'))
    client = createClient({ url: `file:${join(tmpDir, 'orch.sqlite')}` })
    db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder: MIGRATIONS })

    waitingHumanTaskIds = []
    parentWakeupItemIds = []
    resumedQuestionIds = []

    store = new SessionOrchestrationStore({
      getDb: () => db,
      scheduleWrite: async (_label, op) => await op(),
      getSecrets: () => ['ephemeral-mcp-bearer-secret-xyz']
    })

    inbox = new HumanInboxService({
      store,
      getSecrets: () => ['ephemeral-mcp-bearer-secret-xyz'],
      hooks: {
        onTaskWaitingHuman: (taskId) => {
          waitingHumanTaskIds.push(taskId)
        },
        onParentQuestionAsked: (item) => {
          parentWakeupItemIds.push(item.id)
        },
        onQuestionAnswered: (item) => {
          resumedQuestionIds.push(item.id)
          return item.taskId
        }
      }
    })
  })

  afterEach(async () => {
    client.close()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('strictly refuses ANY non-human/agent caller from approving, answering, or withdrawing permission_approval with HUMAN_APPROVAL_REQUIRED', async () => {
    const approval = await inbox.createPermissionApproval({
      sessionId: 'sess-worker',
      taskId: 'task-1',
      payload: {
        toolName: 'system.exec',
        risk: 'execute',
        summary: 'Run migration with token ephemeral-mcp-bearer-secret-xyz'
      }
    })

    // Persisted payload is scrubbed via StreamSecretRedactor.
    expect(JSON.stringify(approval.payload)).not.toContain('ephemeral-mcp-bearer-secret-xyz')
    expect(JSON.stringify(approval.payload)).toContain('[REDACTED]')

    const agentCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: 'sess-lead',
      permissionCeiling: 'full',
      hopDepth: 0
    }
    const systemCaller: OrchestrationCallerContext = {
      kind: 'system',
      permissionCeiling: 'full',
      hopDepth: 0
    }

    await expect(
      inbox.resolvePermissionApproval(agentCaller, approval.id, true)
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.HumanApprovalRequired
    })

    await expect(
      inbox.resolvePermissionApproval(systemCaller, approval.id, true)
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.HumanApprovalRequired
    })

    await expect(
      inbox.answerInboxQuestion(agentCaller, { inboxItemId: approval.id, text: 'approve' })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.HumanApprovalRequired
    })

    await expect(
      inbox.withdrawInboxQuestion(agentCaller, { inboxItemId: approval.id, reason: 'skip' })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.HumanApprovalRequired
    })

    // Item must still be untouched and pending!
    expect((await inbox.getInboxItem(approval.id))?.status).toBe('pending')

    // Local human caller via Host UI can resolve it.
    const approved = await inbox.resolvePermissionApproval(
      createHostHumanCaller(),
      approval.id,
      true
    )
    expect(approved.status).toBe('answered')
    expect(approved.answer).toEqual({ approved: true, answeredBy: 'human' })
  })

  it('fails closed to waiting_human when confirmation surface is unavailable (never auto-approves or misreports denial)', async () => {
    const unavailableResult = await inbox.requestPermissionApprovalWithSurface({
      sessionId: 'sess-worker',
      taskId: 'task-surface-1',
      payload: {
        toolName: 'file.write',
        risk: 'write',
        summary: 'Write config file'
      },
      confirmSurface: async () => {
        throw new ToolConfirmationUnavailableError('No confirmation window mounted')
      }
    })

    expect(unavailableResult.status).toBe('waiting_human_surface_unavailable')
    expect(unavailableResult.inboxItem.status).toBe('pending')
    expect(waitingHumanTaskIds).toContain('task-surface-1')
    expect(await inbox.isTaskWaitingHuman('task-surface-1')).toBe(true)

    // Surface missing altogether also fails closed into waiting_human.
    const missingSurface = await inbox.requestPermissionApprovalWithSurface({
      sessionId: 'sess-worker',
      taskId: 'task-surface-2',
      payload: {
        toolName: 'system.exec',
        risk: 'execute',
        summary: 'Run tests'
      }
    })
    expect(missingSurface.status).toBe('waiting_human_surface_unavailable')
    expect(waitingHumanTaskIds).toContain('task-surface-2')
  })

  it('supports human_question ask -> waiting_human -> answer, parent-targeted answers, and withdraw terminal guard', async () => {
    await store.ensureSessionRecord({
      sessionId: 'sess-lead',
      title: 'Lead',
      role: 'lead',
      executorProfileId: 'default-pi',
      executorKind: 'pi-core',
      permissionCeiling: 'workspace-write'
    })
    await store.ensureSessionRecord({
      sessionId: 'sess-worker',
      title: 'Worker',
      role: 'worker',
      parentSessionId: 'sess-lead',
      executorProfileId: 'profile:cli:claude',
      executorKind: 'claude',
      permissionCeiling: 'workspace-write'
    })

    const workerCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: 'sess-worker',
      permissionCeiling: 'workspace-write',
      hopDepth: 1
    }

    // 1. Human-targeted blocking question.
    const { inboxItem: humanQ } = await inbox.askQuestion(workerCaller, {
      question: 'Choose cache eviction policy?',
      options: ['LRU', 'LFU'],
      target: 'human',
      blocking: true,
      taskId: 'task-q1'
    })
    expect(humanQ.status).toBe('pending')
    expect(waitingHumanTaskIds).toContain('task-q1')

    // Agent cannot answer a human-targeted question.
    await expect(
      inbox.answerInboxQuestion(
        { kind: 'session', sessionId: 'sess-lead', permissionCeiling: 'full', hopDepth: 0 },
        { inboxItemId: humanQ.id, selectedOptions: ['LRU'] }
      )
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.HumanApprovalRequired
    })

    // Human answers with valid choice -> resumes task.
    const answered = await inbox.answerInboxQuestion(createHostHumanCaller(), {
      inboxItemId: humanQ.id,
      selectedOptions: ['LRU']
    })
    expect(answered.item.status).toBe('answered')
    expect(answered.item.answer).toEqual({ selectedOptions: ['LRU'], answeredBy: 'human' })
    expect(answered.resumedTaskId).toBe('task-q1')
    expect(resumedQuestionIds).toContain(humanQ.id)

    // Second answer attempt fails closed with INBOX_ITEM_RESOLVED.
    await expect(
      inbox.answerInboxQuestion(createHostHumanCaller(), {
        inboxItemId: humanQ.id,
        selectedOptions: ['LFU']
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.InboxItemResolved
    })

    // 2. Parent-targeted question wakes parent; authorized parent can answer, unrelated peer cannot.
    const { inboxItem: parentQ } = await inbox.askQuestion(workerCaller, {
      question: 'Should we keep backwards compat shim?',
      options: ['Keep', 'Drop'],
      target: 'parent',
      blocking: true,
      taskId: 'task-q2'
    })
    expect(parentWakeupItemIds).toContain(parentQ.id)

    // Unrelated session is refused.
    await expect(
      inbox.answerInboxQuestion(
        { kind: 'session', sessionId: 'sess-stranger', permissionCeiling: 'full', hopDepth: 0 },
        { inboxItemId: parentQ.id, selectedOptions: ['Keep'] }
      )
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.UnauthorizedCaller
    })

    // Authorized parent session answers cleanly.
    const parentAnswered = await inbox.answerInboxQuestion(
      {
        kind: 'session',
        sessionId: 'sess-lead',
        permissionCeiling: 'workspace-write',
        hopDepth: 0
      },
      { inboxItemId: parentQ.id, selectedOptions: ['Keep'], text: 'Keep for one cycle' }
    )
    expect(parentAnswered.item.answer?.answeredBy).toBe('parent')

    // 3. Withdrawing a pending question permanently blocks late answers.
    const { inboxItem: withdrawQ } = await inbox.askQuestion(workerCaller, {
      question: 'Found it myself?',
      target: 'human',
      blocking: true,
      taskId: 'task-q3'
    })
    const withdrawn = await inbox.withdrawInboxQuestion(workerCaller, {
      inboxItemId: withdrawQ.id,
      reason: 'Resolved via codebase inspection'
    })
    expect(withdrawn.item.status).toBe('withdrawn')

    await expect(
      inbox.answerInboxQuestion(createHostHumanCaller(), {
        inboxItemId: withdrawQ.id,
        text: 'Late human click'
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.InboxItemResolved
    })
  })

  it('redacts secrets in withdrawPendingForTask and keeps null answer on permission_approval / budget_escalation items', async () => {
    const workerCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: 'sess-worker',
      permissionCeiling: 'workspace-write',
      hopDepth: 1
    }

    const { inboxItem: question } = await inbox.askQuestion(workerCaller, {
      question: 'Pending question',
      target: 'human',
      blocking: true,
      taskId: 'task-cleanup'
    })
    const approval = await inbox.createPermissionApproval({
      sessionId: 'sess-worker',
      taskId: 'task-cleanup',
      payload: {
        toolName: 'system.exec',
        risk: 'execute',
        summary: 'Pending approval'
      }
    })
    const escalation = await inbox.createBudgetEscalation({
      sessionId: 'sess-worker',
      taskId: 'task-cleanup',
      payload: {
        runGroupId: 'rg-cleanup',
        reason: 'auto_turns',
        currentCount: 12,
        limit: 12,
        summary: 'Budget exceeded'
      }
    })

    const count = await inbox.withdrawPendingForTask(
      'task-cleanup',
      'Task failed with secret ephemeral-mcp-bearer-secret-xyz'
    )
    expect(count).toBe(3)

    const updatedQ = await inbox.getInboxItem(question.id)
    expect(updatedQ?.status).toBe('withdrawn')
    expect(updatedQ?.answer).toEqual({
      text: 'Task failed with secret [REDACTED]',
      answeredBy: 'parent'
    })

    const updatedApproval = await inbox.getInboxItem(approval.id)
    expect(updatedApproval?.status).toBe('withdrawn')
    expect(updatedApproval?.answer).toBeNull()

    const updatedEscalation = await inbox.getInboxItem(escalation.id)
    expect(updatedEscalation?.status).toBe('withdrawn')
    expect(updatedEscalation?.answer).toBeNull()
  })

  it('passthrough resolves live ToolGateway confirmation from Host Inbox and expires stale/offline approvals honestly', async () => {
    const gatewayDecisions: Array<{
      confirmationId: string
      approved: boolean
      remember?: boolean
    }> = []
    const liveIds = new Set(['confirm-live-1'])
    inbox.setHooks({
      resolveLivePermissionConfirmation: (confirmationId, decision) => {
        if (!liveIds.has(confirmationId)) return false
        liveIds.delete(confirmationId)
        gatewayDecisions.push({
          confirmationId,
          approved: decision.approved,
          remember: decision.remember
        })
        return true
      }
    })

    const liveItem = await inbox.createPermissionApproval({
      sessionId: 'sess-worker',
      taskId: 'task-live-perm',
      payload: {
        toolName: 'system.exec',
        risk: 'execute',
        summary: 'Run unit tests',
        confirmationId: 'confirm-live-1'
      }
    })

    // Non-human callers are strictly rejected with HUMAN_APPROVAL_REQUIRED.
    await expect(
      inbox.resolvePermissionApprovalFromHost(
        { kind: 'session', sessionId: 'sess-lead', permissionCeiling: 'full', hopDepth: 0 },
        { inboxItemId: liveItem.id, approved: true }
      )
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.HumanApprovalRequired })

    // Human approves -> settles live ToolGateway confirmation and marks inbox item answered.
    const liveResult = await inbox.resolvePermissionApprovalFromHost(createHostHumanCaller(), {
      inboxItemId: liveItem.id,
      approved: true,
      remember: false
    })
    expect(liveResult.liveConfirmationSettled).toBe(true)
    expect(liveResult.status).toBe('settled_live')
    expect(liveResult.item.status).toBe('answered')
    expect(liveResult.item.answer).toEqual({ approved: true, answeredBy: 'human' })
    expect(gatewayDecisions).toEqual([
      { confirmationId: 'confirm-live-1', approved: true, remember: false }
    ])

    // Offline / post-restart confirmation with no live gateway promise expires honestly (never lies).
    const staleItem = await inbox.createPermissionApproval({
      sessionId: 'sess-worker',
      taskId: 'task-stale-perm',
      payload: {
        toolName: 'file.write',
        risk: 'write',
        summary: 'Write stale patch',
        confirmationId: 'confirm-already-gone'
      }
    })
    const staleResult = await inbox.resolvePermissionApprovalFromHost(createHostHumanCaller(), {
      inboxItemId: staleItem.id,
      approved: true
    })
    expect(staleResult.liveConfirmationSettled).toBe(false)
    expect(staleResult.status).toBe('expired_no_live_request')
    expect(staleResult.item.status).toBe('expired')
  })
})
