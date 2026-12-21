import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { A2AClient } from '@talex-touch/tuff-intelligence'
import {
  SessionOrchestrationV2Events,
  type OrchestrationUserMessagePayload
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import type { MainDatabase } from '../../db/db-write'
import * as schema from '../../db/schema'
import { orchestrationEnvironments } from '../../db/schema'
import {
  getSecureStoreValue,
  isSecureStoreAvailable,
  setSecureStoreValue
} from '../../utils/secure-store'
import {
  createHostHumanCaller,
  DEFAULT_PI_EXECUTOR_PROFILE_ID,
  EnvironmentFederationService,
  SessionOrchestrationModule,
  startOrchestrationA2AFederationNode,
  type OrchestrationCallerContext,
  type SessionDispatchRequest,
  type SessionExecutionAdapter
} from './index'

const MIGRATIONS = resolve(__dirname, '../../../../resources/db/migrations')

function makeSessionCaller(params: {
  sessionId: string
  permissionCeiling: OrchestrationCallerContext['permissionCeiling']
  hopDepth?: number
  runGroupId?: string
  runId?: string
}): OrchestrationCallerContext {
  return {
    kind: 'session',
    sessionId: params.sessionId,
    permissionCeiling: params.permissionCeiling,
    hopDepth: params.hopDepth ?? 0,
    ...(params.runGroupId ? { runGroupId: params.runGroupId } : {}),
    ...(params.runId ? { runId: params.runId } : {})
  }
}

async function createMigratedDb(): Promise<{ db: MainDatabase; cleanup: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'tuff-orch-b6-'))
  const dbPath = join(dir, 'test.sqlite')
  const client = createClient({ url: `file:${dbPath}` })
  const db = drizzle(client, { schema }) as unknown as MainDatabase
  await migrate(db as never, { migrationsFolder: MIGRATIONS })
  await client.execute('PRAGMA foreign_keys = ON;')
  return {
    db,
    cleanup: async () => {
      client.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

function createFakeAdapter(dispatches: SessionDispatchRequest[]): SessionExecutionAdapter {
  let seq = 0
  return {
    async listExecutors(environmentId = 'local') {
      return [
        {
          profileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
          label: 'Pi Core',
          executorKind: 'pi-core',
          runtimeProvider: 'pi-core',
          available: true,
          models: ['claude-sonnet-4'],
          supportsWorktree: true,
          supportsSteer: false,
          environmentId
        }
      ]
    },
    async dispatchSession(req) {
      dispatches.push(req)
      seq += 1
      return {
        accepted: true,
        mode: req.mode,
        runId: req.runId ?? `run_b6_${seq}`
      }
    }
  }
}

describe('Batch 6 HITL, structured output, project lifecycle & A2A federation loops (L023–L026)', () => {
  let cleanupDb: (() => Promise<void>) | null = null
  let tmpDirs: string[] = []

  const makeTmpDir = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tmpDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    tmpDirs = []
  })

  afterEach(async () => {
    if (cleanupDb) {
      await cleanupDb()
      cleanupDb = null
    }
    for (const dir of tmpDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
    tmpDirs = []
  })

  it('L023: sendToUser delivers redacted verbatim progress mid-turn & pendingRequest strictly isolates human_question from approvals', async () => {
    const migrated = await createMigratedDb()
    cleanupDb = migrated.cleanup
    const dispatches: SessionDispatchRequest[] = []
    const userMessages: OrchestrationUserMessagePayload[] = []

    const mod = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => migrated.db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: makeTmpDir('tuff-b6-art-'),
      adapter: createFakeAdapter(dispatches),
      isEnabled: () => true,
      getSecrets: () => ['sk-secret-user-leak-999']
    })
    mod.sessionBus.setHooks({
      onUserMessage: (payload) => userMessages.push(payload)
    })

    const lead = await mod.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Lead HITL',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
      role: 'lead',
      permissionMode: 'workspace-write',
      initialPrompt: 'Run audit'
    })
    const runGroupId = lead.session.rootRunGroupId!
    const leadCaller = makeSessionCaller({
      sessionId: lead.sessionId,
      permissionCeiling: 'workspace-write',
      runGroupId
    })

    // 1. sendToUser delivers verbatim redacted progress WITHOUT ending active working turn.
    const sent = await mod.sessionBus.sendToUser(leadCaller, {
      message: 'Step 1 done; token=sk-secret-user-leak-999 scrubbed.'
    })
    expect(sent.redacted).toBe(true)
    expect(userMessages.length).toBe(1)
    expect(userMessages[0]!.message).not.toContain('sk-secret-user-leak-999')
    const afterSendSession = await mod.store.getSessionRecord(lead.sessionId)
    expect(afterSendSession?.state).toBe('working')

    // Rejects > 4000 chars.
    await expect(
      mod.sessionBus.sendToUser(leadCaller, { message: 'a'.repeat(4001) })
    ).rejects.toThrow(/4,000/)

    // 2. Create 3 inbox items: permission_approval, budget_escalation, and 2 human_questions (parent & human).
    const delegated = await mod.taskDag.delegateTask(leadCaller, {
      objective: 'Worker asking questions',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID
    })
    const workerSessionId = delegated.childSessionId!
    const workerCaller = makeSessionCaller({
      sessionId: workerSessionId,
      permissionCeiling: 'workspace-write',
      hopDepth: 1,
      runGroupId
    })

    const permItem = await mod.humanInbox.createPermissionApproval({
      sessionId: workerSessionId,
      taskId: delegated.taskId,
      payload: { toolName: 'bash', risk: 'execute', summary: 'Run rm -rf' }
    })
    const budgetItem = await mod.humanInbox.createBudgetEscalation({
      sessionId: workerSessionId,
      payload: {
        runGroupId,
        reason: 'auto_turns',
        currentCount: 12,
        limit: 12,
        summary: 'Auto turn limit'
      }
    })
    const parentQ = await mod.humanInbox.askQuestion(workerCaller, {
      question: 'Use postgres or sqlite?',
      options: ['postgres', 'sqlite'],
      target: 'parent',
      blocking: true
    })
    const humanQ = await mod.humanInbox.askQuestion(workerCaller, {
      question: 'Approve production cut?',
      target: 'human',
      blocking: false
    })

    // pending_request(list) for Lead MUST NEVER contain permission_approval or budget_escalation!
    const listed = await mod.humanInbox.handlePendingRequest(leadCaller, { action: 'list' })
    const listedIds = (listed.items ?? []).map((i) => i.id)
    expect(listedIds).toContain(parentQ.inboxItem.id)
    expect(listedIds).not.toContain(permItem.id)
    expect(listedIds).not.toContain(budgetItem.id)
    expect(listedIds).not.toContain(humanQ.inboxItem.id)

    // pending_request(read/respond) on permission_approval or budget_escalation MUST throw HUMAN_APPROVAL_REQUIRED!
    await expect(
      mod.humanInbox.handlePendingRequest(leadCaller, { action: 'read', requestId: permItem.id })
    ).rejects.toThrow(/HUMAN_APPROVAL_REQUIRED/)
    await expect(
      mod.humanInbox.handlePendingRequest(leadCaller, {
        action: 'respond',
        requestId: budgetItem.id,
        answers: { text: 'approve' }
      })
    ).rejects.toThrow(/HUMAN_APPROVAL_REQUIRED/)
    await expect(
      mod.humanInbox.handlePendingRequest(leadCaller, {
        action: 'respond',
        requestId: humanQ.inboxItem.id,
        answers: { text: 'yes' }
      })
    ).rejects.toThrow(/HUMAN_APPROVAL_REQUIRED/)

    // Authorized parent CAN read & respond to target='parent' question cleanly!
    const readParent = await mod.humanInbox.handlePendingRequest(leadCaller, {
      action: 'read',
      requestId: parentQ.inboxItem.id
    })
    expect(readParent.item?.id).toBe(parentQ.inboxItem.id)

    const answered = await mod.humanInbox.handlePendingRequest(leadCaller, {
      action: 'respond',
      requestId: parentQ.inboxItem.id,
      answers: { selectedOptions: ['sqlite'] }
    })
    expect(answered.item?.status).toBe('answered')

    await mod.onDestroy()
  })

  it('L024: durable SQLite orchestration_output_contracts survive cold restarts, accept JSON strings <= 200k & preserve contract on validation retry', async () => {
    const migrated = await createMigratedDb()
    cleanupDb = migrated.cleanup
    const dispatches: SessionDispatchRequest[] = []
    const artDir = makeTmpDir('tuff-b6-art24-')

    const mod1 = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => migrated.db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: artDir,
      adapter: createFakeAdapter(dispatches),
      isEnabled: () => true
    })

    const sess = await mod1.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Output Contract Worker',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
      permissionMode: 'review'
    })

    const schemaSpec = {
      type: 'object',
      required: ['verdict', 'score'],
      properties: {
        verdict: { type: 'string', enum: ['pass', 'fail'] },
        score: { type: 'number' }
      }
    }
    await mod1.sessionBus.sendSession(createHostHumanCaller(), {
      sessionId: sess.sessionId,
      message: 'Return structured audit',
      outputSchema: schemaSpec
    })
    await mod1.onDestroy()

    // Cold restart with a brand new module instance (empty in-memory maps!).
    const mod2 = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => migrated.db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: artDir,
      adapter: createFakeAdapter(dispatches),
      isEnabled: () => true
    })

    const workerCaller = makeSessionCaller({
      sessionId: sess.sessionId,
      permissionCeiling: 'review'
    })

    // 1. Oversized JSON string rejected cleanly without destroying contract.
    const tooLarge = await mod2.sessionBus.submitOutput(workerCaller, {
      json: 'x'.repeat(200_001)
    })
    expect(tooLarge.accepted).toBe(false)
    expect(tooLarge.validationErrors?.[0]?.path).toBe('$')

    // 2. Malformed JSON string rejected cleanly without destroying contract.
    const malformed = await mod2.sessionBus.submitOutput(workerCaller, {
      json: '{"verdict": '
    })
    expect(malformed.accepted).toBe(false)
    expect(malformed.validationErrors?.[0]?.message).toContain('Invalid JSON string')

    // 3. Schema violation returns exact path without destroying contract.
    const invalid = await mod2.sessionBus.submitOutput(workerCaller, {
      json: JSON.stringify({ verdict: 'maybe', score: 'NaN' })
    })
    expect(invalid.accepted).toBe(false)
    expect((invalid.validationErrors ?? []).length).toBeGreaterThanOrEqual(1)

    // 4. Valid JSON string succeeds and persists in SQLite!
    const valid = await mod2.sessionBus.submitOutput(workerCaller, {
      json: JSON.stringify({ verdict: 'pass', score: 98 })
    })
    expect(valid.accepted).toBe(true)
    await mod2.onDestroy()

    // 5. Another cold restart: waitSession({ untilOutput: true }) immediately sees accepted output from SQLite!
    const mod3 = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => migrated.db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: artDir,
      adapter: createFakeAdapter(dispatches),
      isEnabled: () => true
    })
    const waitRes = await mod3.sessionBus.waitSession(createHostHumanCaller(), {
      sessionId: sess.sessionId,
      timeoutMs: 200,
      untilOutput: true
    })
    expect(waitRes.settled).toBe(true)
    expect(waitRes.structuredOutput).toEqual({ verdict: 'pass', score: 98 })
    await mod3.onDestroy()
  })

  it('L025: ProjectLifecycleService manages create/initGit, clone URL/dir guards, scripts/trackedFolders & disk-preserving delete', async () => {
    const migrated = await createMigratedDb()
    cleanupDb = migrated.cleanup
    const dispatches: SessionDispatchRequest[] = []

    const mod = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => migrated.db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: makeTmpDir('tuff-b6-art25-'),
      adapter: createFakeAdapter(dispatches),
      isEnabled: () => true
    })

    const host = createHostHumanCaller()
    const repoDir = join(makeTmpDir('tuff-b6-proj-'), 'new-repo')

    // 1. Create with `initGit: true` initializes real Git repo + README + initial commit.
    const created = await mod.projectLifecycle.createProject(host, {
      title: 'Demo Repo',
      workspaceRoot: repoDir,
      initGit: true,
      defaultThreadEnvMode: 'worktree',
      scripts: [
        {
          id: 'setup',
          name: 'Setup',
          command: 'echo ready',
          runOnWorktreeCreate: true,
          runOnSettle: true
        }
      ],
      trackedFolders: [repoDir],
      autoPull: true
    })
    expect(existsSync(join(repoDir, '.git'))).toBe(true)
    expect(existsSync(join(repoDir, 'README.md'))).toBe(true)
    expect(created.defaultThreadEnvMode).toBe('worktree')
    expect(created.scripts).toHaveLength(1)

    // Duplicate rootPath rejected with PROJECT_ALREADY_EXISTS.
    await expect(
      mod.projectLifecycle.createProject(host, { title: 'Dup', workspaceRoot: repoDir })
    ).rejects.toThrow(/PROJECT_ALREADY_EXISTS/)

    // 2. Clone URL allowlist blocks `file://` and `-` option injection; non-empty destination blocked.
    await expect(
      mod.projectLifecycle.cloneProject(host, {
        repoUrl: 'file:///etc/passwd',
        destinationPath: join(makeTmpDir('tuff-b6-clone1-'), 'dest')
      })
    ).rejects.toThrow(/PROJECT_CLONE_URL_FORBIDDEN/)

    await expect(
      mod.projectLifecycle.cloneProject(host, {
        repoUrl: '--upload-pack=evil',
        destinationPath: join(makeTmpDir('tuff-b6-clone2-'), 'dest')
      })
    ).rejects.toThrow(/PROJECT_CLONE_URL_FORBIDDEN/)

    const nonEmptyDir = makeTmpDir('tuff-b6-nonempty-')
    writeFileSync(join(nonEmptyDir, 'existing.txt'), 'keep me', 'utf8')
    await expect(
      mod.projectLifecycle.cloneProject(host, {
        repoUrl: 'https://github.com/talex-touch/tuff.git',
        destinationPath: nonEmptyDir
      })
    ).rejects.toThrow(/PROJECT_CLONE_DESTINATION_NOT_EMPTY/)

    // 3. Update project enforces <= 128 trackedFolders and updates metadata cleanly.
    await expect(
      mod.projectLifecycle.updateProject(host, {
        projectId: created.id,
        trackedFolders: Array.from({ length: 129 }, (_, idx) => `/repo/${idx}`)
      })
    ).rejects.toThrow(/128/)

    const updated = await mod.projectLifecycle.updateProject(host, {
      projectId: created.id,
      name: 'Demo Repo Renamed',
      projectIcon: { type: 'emoji', value: '🚀' }
    })
    expect(updated.name).toBe('Demo Repo Renamed')
    expect(updated.projectIcon).toEqual({ type: 'emoji', value: '🚀' })

    // Run `runOnSettle` script hook.
    const scriptRuns = await mod.projectLifecycle.runProjectSettleScripts(
      created.id,
      created.rootPath,
      'runOnSettle'
    )
    expect(scriptRuns).toHaveLength(1)
    expect(scriptRuns[0]!.ok).toBe(true)
    expect(scriptRuns[0]!.output).toContain('ready')

    // 4. Active session blocks delete without force; delete with force preserves files on disk!
    await mod.sessionBus.spawnSession(host, {
      title: 'Bound session',
      projectId: created.id,
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID
    })
    await expect(
      mod.projectLifecycle.deleteProject(host, { projectId: created.id })
    ).rejects.toThrow(/PROJECT_NOT_EMPTY/)

    const deleted = await mod.projectLifecycle.deleteProject(host, {
      projectId: created.id,
      force: true
    })
    expect(deleted.deleted).toBe(true)
    expect(deleted.diskPreserved).toBe(true)
    expect(existsSync(join(repoDir, 'README.md'))).toBe(true) // Disk 100% preserved!

    await mod.onDestroy()
  })

  it('L026: hermetic dual-node loopback A2A federation links via host card, encrypts token in local-secret, delegates remote skill, fails closed when offline & revokes on unlink', async () => {
    const migrated = await createMigratedDb()
    cleanupDb = migrated.cleanup
    const secureRoot = makeTmpDir('tuff-b6-sec-')
    const cancelledRemoteTaskIds: string[] = []

    // Start real loopback A2A Node B exposing all 5 `tuff.orchestration.*` skills!
    const nodeB = await startOrchestrationA2AFederationNode({
      name: 'Remote Worker Node B',
      handlers: {
        capabilities: async () => ({
          environmentId: 'remote-node-b',
          executors: [{ profileId: DEFAULT_PI_EXECUTOR_PROFILE_ID, available: true }]
        }),
        delegate: async (args) => ({
          taskId: 'remote_task_1',
          objective: args.objective,
          status: 'completed',
          summary: `Remote Node B executed: ${String(args.objective ?? '')}`
        }),
        send: async (args) => ({ accepted: true, sessionId: args.sessionId }),
        read: async (args) => ({ sessionId: args.sessionId, content: 'remote log' }),
        cancel: async (args) => {
          cancelledRemoteTaskIds.push(String(args.taskId ?? ''))
          return { cancelled: true, taskId: args.taskId }
        }
      }
    })

    try {
      const pairingCards: string[] = []
      const fed = new EnvironmentFederationService({
        getDb: () => migrated.db,
        scheduleWrite: async (_label, op) => await op(),
        secureStore: {
          isAvailable: () => isSecureStoreAvailable(secureRoot),
          getValue: (key, purpose) => getSecureStoreValue(secureRoot, key, purpose),
          setValue: (key, value, purpose) => setSecureStoreValue(secureRoot, key, value, purpose)
        },
        probeTimeoutMs: 1_500,
        onPairingCardRequested: (card) => pairingCards.push(card.pairingCardId),
        onRevokeRemoteNode: async () => {
          nodeB.revokeToken()
          return 0
        }
      })

      const host = createHostHumanCaller()
      const sessionCaller = makeSessionCaller({
        sessionId: 'sess_a_1',
        permissionCeiling: 'workspace-write'
      })

      // 1. Session requests link -> creates pending Host Pairing Card (never accepts token in chat).
      const pending = await fed.linkEnvironment(sessionCaller, {
        label: 'WorkMac Node B',
        url: nodeB.url,
        requestedAccess: 'workspace-write'
      })
      expect(pending.status).toBe('pending')
      expect(pairingCards).toContain(pending.pairingCardId)

      // Non-human caller CANNOT complete pairing (`HUMAN_APPROVAL_REQUIRED`).
      await expect(
        fed.completeEnvironmentLink(sessionCaller, {
          environmentId: pending.environment.environmentId,
          bearerToken: nodeB.token
        })
      ).rejects.toThrow(/HUMAN_APPROVAL_REQUIRED/)

      // 2. Host human completes pairing -> token encrypted in `local-secret` (NOT plaintext in SQLite!).
      const linked = await fed.completeEnvironmentLink(host, {
        environmentId: pending.environment.environmentId,
        bearerToken: nodeB.token
      })
      expect(linked.status).toBe('online')

      const rawRows = await migrated.db.select().from(orchestrationEnvironments)
      const serializedDb = JSON.stringify(rawRows)
      expect(serializedDb).not.toContain(nodeB.token)

      // 3. `listEnvironments` lists local + online Node B.
      const envList = await fed.listEnvironments(host)
      expect(envList.environments.some((e) => e.isLocal)).toBe(true)
      expect(
        envList.environments.some(
          (e) => e.environmentId === linked.environmentId && e.status === 'online'
        )
      ).toBe(true)

      // 4. Remote skill execution succeeds over real loopback A2A JSON-RPC 2.0!
      const delegated = await fed.invokeRemoteSkill({
        environmentId: linked.environmentId,
        skillId: 'tuff.orchestration.delegate',
        arguments: { objective: 'Build macOS arm64 artifact' },
        requiredAccess: 'workspace-write'
      })
      expect(delegated.status).toBe('completed')
      expect(delegated.data.summary).toContain('Remote Node B executed: Build macOS arm64 artifact')

      // Access ceiling enforced fail-closed (`full` > `workspace-write`).
      await expect(
        fed.invokeRemoteSkill({
          environmentId: linked.environmentId,
          skillId: 'tuff.orchestration.delegate',
          arguments: { objective: 'Escalate' },
          requiredAccess: 'full'
        })
      ).rejects.toThrow(/PERMISSION_ESCALATION_FORBIDDEN/)

      // Update preferences (`defaultStartFromOrigin`).
      const updatedPrefs = await fed.updateEnvironmentPreferences(host, {
        environmentId: linked.environmentId,
        preferences: { defaultStartFromOrigin: true }
      })
      expect(updatedPrefs.preferences.defaultStartFromOrigin).toBe(true)
      expect(await fed.getDefaultStartFromOrigin(linked.environmentId)).toBe(true)

      // 5. `unlinkEnvironment` cancels active remote task, rotates/deletes token & marks unlinked!
      const unlinked = await fed.unlinkEnvironment(host, {
        environmentId: linked.environmentId
      })
      expect(unlinked.unlinked).toBe(true)
      expect(unlinked.terminatedRemoteSessions).toBe(1)
      expect(cancelledRemoteTaskIds).toContain('remote_task_1')

      // Subsequent calls to unlinked environment fail closed (`ENVIRONMENT_UNLINKED`),
      // AND direct A2A RPC calls with the revoked token return HTTP 401 immediately!
      await expect(
        fed.invokeRemoteSkill({
          environmentId: linked.environmentId,
          skillId: 'tuff.orchestration.capabilities',
          arguments: {},
          requiredAccess: 'read-only'
        })
      ).rejects.toThrow(/ENVIRONMENT_UNLINKED/)

      const staleClient = new A2AClient({
        baseUrl: nodeB.url,
        token: nodeB.token,
        timeoutMs: 1_500,
        allowHttpLoopback: true
      })
      await expect(
        staleClient.sendTask({
          id: 'revoked_probe',
          message: {
            role: 'user',
            parts: [
              { type: 'data', data: { skill: 'tuff.orchestration.capabilities', arguments: {} } }
            ]
          }
        })
      ).rejects.toMatchObject({ status: 401 })

      // 6. Remote offline fails closed within < 3 seconds (`ENVIRONMENT_UNREACHABLE`)!
      await nodeB.close()
      const offlinePending = await fed.linkEnvironment(host, {
        label: 'Offline Node',
        url: nodeB.url,
        requestedAccess: 'read-only'
      })
      const started = Date.now()
      await expect(
        fed.completeEnvironmentLink(host, {
          environmentId: offlinePending.environment.environmentId,
          bearerToken: 'any-token'
        })
      ).rejects.toThrow(/ENVIRONMENT_UNREACHABLE/)
      expect(Date.now() - started).toBeLessThan(3_000)

      // 7. Verify all 27 v2 Host Transport handlers register cleanly and enforce `assertHostOwned`
      // without changing the 15-handler v1 `onInit` count!
      const mod = new SessionOrchestrationModule({
        storeOptions: {
          getDb: () => migrated.db,
          scheduleWrite: async (_label, op) => await op()
        },
        artifactBaseDir: makeTmpDir('tuff-b6-v2t-'),
        isEnabled: () => true
      })
      const handlers = new Map<unknown, (payload: never, ctx: never) => unknown>()
      const disposeV2 = mod.registerV2TransportHandlers({
        on: (event, handler) => {
          handlers.set(event, handler)
          return () => handlers.delete(event)
        }
      })
      expect(handlers.size).toBe(27)
      const listEnvHandler = handlers.get(SessionOrchestrationV2Events.listEnvironments)!
      await expect(
        listEnvHandler(undefined as never, { plugin: { name: 'evil-plugin' } } as never)
      ).rejects.toThrow(/HOST_ONLY_CAPABILITY/)
      disposeV2()
      expect(handlers.size).toBe(0)
      await mod.onDestroy()
    } finally {
      await nodeB.close().catch(() => undefined)
    }
  })
})
