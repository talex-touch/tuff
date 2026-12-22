import type { MainDatabase } from '../../db/db-write'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SessionOrchestrationErrorCode,
  type OrchestrationProjectConfigRecord
} from '@talex-touch/utils/types/session-orchestration'
import * as schema from '../../db/schema'
import { GitWorktreeManager } from '../ai/worktree'
import { OrchestrationBudgetGuard } from './budget-guard'
import type { OrchestrationCallerContext } from './errors'
import { HumanInboxService } from './human-inbox-service'
import { MultiRepoWorktreeCoordinator, resolveTargetMultiRepoList } from './multi-repo-worktree'
import {
  createDefaultSessionExecutionAdapter,
  DEFAULT_PI_EXECUTOR_PROFILE_ID,
  SessionBusService
} from './session-bus-service'
import { SessionOrchestrationStore } from './session-orchestration-store'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Tuff Test',
      GIT_AUTHOR_EMAIL: 'tuff-test@example.com',
      GIT_COMMITTER_NAME: 'Tuff Test',
      GIT_COMMITTER_EMAIL: 'tuff-test@example.com',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C'
    }
  })
  return stdout.trim()
}

async function initTempGitRepo(dir: string, initialContent = 'v1\n'): Promise<string> {
  await mkdir(dir, { recursive: true })
  await git(dir, ['init', '-b', 'main'])
  await git(dir, ['config', 'user.email', 'tuff-test@example.com'])
  await git(dir, ['config', 'user.name', 'Tuff Test'])
  await writeFile(path.join(dir, 'README.md'), initialContent, 'utf8')
  await git(dir, ['add', 'README.md'])
  await git(dir, ['commit', '-m', 'init'])
  return dir
}

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MIGRATIONS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

function humanCaller(
  ceiling: OrchestrationCallerContext['permissionCeiling'] = 'full'
): OrchestrationCallerContext {
  return {
    kind: 'human',
    permissionCeiling: ceiling,
    hopDepth: 0
  }
}

describe('Batch 3 worktree & multi-repo loops (L007–L010)', () => {
  let tmpRoot: string
  let wtBaseDir: string
  let client: ReturnType<typeof createClient>
  let db: MainDatabase
  let store: SessionOrchestrationStore
  let manager: GitWorktreeManager
  let bus: SessionBusService
  let storedArtifacts: Array<{ id: string; kind: string; title: string; content: string }>
  let projectConfigs: Map<string, OrchestrationProjectConfigRecord>

  beforeEach(async () => {
    tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'tuff-b3-wt-'))
    wtBaseDir = path.join(tmpRoot, 'managed-worktrees')
    client = createClient({ url: `file:${path.join(tmpRoot, 'batch3.sqlite')}` })
    const rawDb = drizzle(client, { schema })
    await migrate(rawDb, { migrationsFolder: MIGRATIONS })
    await client.execute('PRAGMA foreign_keys = ON')
    db = rawDb as unknown as MainDatabase
    store = new SessionOrchestrationStore({
      getDb: () => db,
      scheduleWrite: async (_label, op) => await op()
    })
    manager = new GitWorktreeManager({ baseDir: wtBaseDir })
    storedArtifacts = []
    projectConfigs = new Map()

    const baseAdapter = createDefaultSessionExecutionAdapter(store)
    const adapter = {
      ...baseAdapter,
      async acquireWorktree(
        options: Parameters<NonNullable<typeof baseAdapter.acquireWorktree>>[0]
      ) {
        const lease = await manager.acquireWorktree({
          runId: options.runId ?? `run_${Date.now()}`,
          conversationId: options.sessionId,
          repoRoot: options.repoRoot,
          ...(options.baseRef ? { baseRef: options.baseRef } : {}),
          ...(options.slug ? { branchPrefix: `tuff/${options.slug}` } : {}),
          ...(options.startFromOrigin !== undefined
            ? { startFromOrigin: options.startFromOrigin }
            : {}),
          ...(options.failIfOriginUnavailable !== undefined
            ? { failIfOriginUnavailable: options.failIfOriginUnavailable }
            : {})
        })
        return {
          worktreeId: lease.worktreeId,
          worktreePath: lease.worktreePath,
          branch: lease.branchName ?? lease.baseRef,
          ...(lease.startedFromOrigin !== undefined
            ? { startedFromOrigin: lease.startedFromOrigin }
            : {})
        }
      },
      async attachExistingWorktree(
        options: Parameters<NonNullable<typeof baseAdapter.attachExistingWorktree>>[0]
      ) {
        const lease = await manager.attachExistingWorktree({
          runId: options.runId ?? `run_${Date.now()}`,
          conversationId: options.sessionId,
          repoRoot: options.repoRoot,
          worktreePath: options.worktreePath
        })
        return {
          worktreeId: lease.worktreeId,
          worktreePath: lease.worktreePath,
          branch: lease.branchName ?? lease.baseRef,
          startedFromOrigin: false
        }
      },
      async inspectWorktreeStatus(worktreeId: string) {
        const lease = manager.getLease(worktreeId)
        const status = await manager.inspectWorktree(worktreeId)
        return {
          worktreeId: status.worktreeId,
          worktreePath: status.worktreePath,
          branch: status.branchName,
          projectRoot: lease?.repoRoot ?? null,
          dirty: status.dirty,
          ahead: status.ahead,
          behind: status.behind
        }
      },
      async listWorktreesAndBranches(
        repoRoot: string,
        options?: Parameters<NonNullable<typeof baseAdapter.listWorktreesAndBranches>>[1]
      ) {
        return await manager.listWorkspaceBranchesAndWorktrees(repoRoot, options)
      },
      async runWorktreeSetupScripts(
        worktreePath: string,
        scripts: Parameters<NonNullable<typeof baseAdapter.runWorktreeSetupScripts>>[1]
      ) {
        return await manager.runWorktreeSetupScripts(worktreePath, scripts)
      },
      async mergeWorktreeBack(
        options: Parameters<NonNullable<typeof baseAdapter.mergeWorktreeBack>>[0]
      ) {
        return await manager.mergeWorktreeBack(options)
      },
      async revertWorktreeMerge(repoRoot: string, preMergeHead: string) {
        return await manager.revertWorktreeMerge(repoRoot, preMergeHead)
      },
      async releaseWorktreeIfClean(worktreeId: string) {
        try {
          const st = await manager.inspectWorktree(worktreeId)
          if (st.dirty) return { removed: false, dirty: true }
          const res = await manager.releaseWorktree(worktreeId, { force: false })
          return { removed: res.removed, dirty: false }
        } catch {
          return { removed: false, dirty: false }
        }
      },
      async getProjectConfig(projectId: string) {
        return projectConfigs.get(projectId) ?? null
      }
    }

    bus = new SessionBusService({
      store,
      budgetGuard: new OrchestrationBudgetGuard(),
      humanInbox: new HumanInboxService({ store }),
      adapter,
      worktreeManager: manager,
      storeArtifact: async (input) => {
        const id = `art_${storedArtifacts.length + 1}`
        storedArtifacts.push({ id, kind: input.kind, title: input.title, content: input.content })
        return { artifact: { id } }
      }
    })
  })

  afterEach(async () => {
    await manager.disposeAll({ force: true }).catch(() => undefined)
    client.close()
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('L007: worktreeStatus, worktreeList (filtering/detached exclusion/pagination), and duplicate handoff guard', async () => {
    const repoRoot = await initTempGitRepo(path.join(tmpRoot, 'repo-l007'))
    await git(repoRoot, ['branch', 'feat/alpha'])
    await git(repoRoot, ['branch', 'feat/beta'])
    // Add a detached worktree to verify listWorktreesAndBranches excludes it.
    const detachedPath = path.join(tmpRoot, 'detached-wt')
    await git(repoRoot, ['worktree', 'add', '--detach', detachedPath, 'HEAD'])

    const spawned = await bus.spawnSession(humanCaller(), {
      title: 'Lead L007',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
      cwd: repoRoot
    })

    const statusBefore = await bus.worktreeStatus(humanCaller(), { sessionId: spawned.sessionId })
    expect(statusBefore.attached).toBe(false)
    expect(statusBefore.worktreeId).toBeNull()

    const handoff = await bus.worktreeHandoff(humanCaller(), {
      sessionId: spawned.sessionId,
      slug: 'iso-a'
    })
    expect(handoff.worktreeId).toBeTruthy()
    expect(handoff.branch).toContain('tuff/iso-a/')

    // Write a dirty file in the worktree and verify status reflects dirty=true.
    await writeFile(path.join(handoff.worktreePath, 'dirty.txt'), 'change\n', 'utf8')
    const statusAfter = await bus.worktreeStatus(humanCaller(), { sessionId: spawned.sessionId })
    expect(statusAfter.attached).toBe(true)
    expect(statusAfter.dirty).toBe(true)
    expect(statusAfter.worktreeId).toBe(handoff.worktreeId)

    // Duplicate worktree handoff MUST fail closed with WORKTREE_ALREADY_ATTACHED (0 orphan leak).
    const leaseCountBefore = manager.listLeases().length
    await expect(
      bus.worktreeHandoff(humanCaller(), { sessionId: spawned.sessionId, slug: 'iso-b' })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.WorktreeAlreadyAttached })
    expect(manager.listLeases().length).toBe(leaseCountBefore)

    // List worktrees & branches: excludes detached worktree, shows ownerSessionId, paginates cleanly.
    const page1 = await bus.worktreeList(humanCaller(), {
      sessionId: spawned.sessionId,
      limit: 2
    })
    expect(page1.entries.length).toBe(2)
    expect(page1.nextCursor).toBeTruthy()
    expect(page1.entries.every((e) => e.worktreePath !== detachedPath)).toBe(true)

    const page2 = await bus.worktreeList(humanCaller(), {
      sessionId: spawned.sessionId,
      cursor: page1.nextCursor!,
      limit: 10
    })
    const allEntries = [...page1.entries, ...page2.entries]
    const ownedEntry = allEntries.find((e) => e.worktreeId === handoff.worktreeId)
    expect(ownedEntry?.ownerSessionId).toBe(spawned.sessionId)
    expect(allEntries.some((e) => e.name === 'feat/alpha')).toBe(true)
    expect(allEntries.every((e) => !e.worktreePath?.endsWith('detached-wt'))).toBe(true)

    // Query filter narrows results accurately.
    const filtered = await bus.worktreeList(humanCaller(), {
      sessionId: spawned.sessionId,
      query: 'beta'
    })
    expect(filtered.entries.map((e) => e.name)).toEqual(['feat/beta'])
  })

  it('L008: startFromOrigin against bare remote, existing_worktree containment, and setup script rollback', async () => {
    // 1. Set up bare remote + local repo + peer push advancing origin/main ahead of local main.
    const bareRemote = path.join(tmpRoot, 'origin.git')
    await mkdir(bareRemote, { recursive: true })
    await git(bareRemote, ['init', '--bare', '-b', 'main'])

    const localRepo = await initTempGitRepo(path.join(tmpRoot, 'local-repo'), 'base\n')
    await git(localRepo, ['remote', 'add', 'origin', bareRemote])
    await git(localRepo, ['push', '-u', 'origin', 'main'])

    // Clone into a second checkout and push a newer commit to origin/main without pulling in localRepo.
    const peerClone = path.join(tmpRoot, 'peer-clone')
    await execFileAsync('git', ['clone', bareRemote, peerClone])
    await git(peerClone, ['config', 'user.email', 'peer@example.com'])
    await git(peerClone, ['config', 'user.name', 'Peer'])
    await writeFile(path.join(peerClone, 'REMOTE_ONLY.txt'), 'from-origin\n', 'utf8')
    await git(peerClone, ['add', 'REMOTE_ONLY.txt'])
    await git(peerClone, ['commit', '-m', 'remote advance'])
    await git(peerClone, ['push', 'origin', 'main'])

    // Acquire with startFromOrigin: true -> must fetch and contain REMOTE_ONLY.txt!
    const fromOrigin = await bus.spawnSession(humanCaller(), {
      title: 'Origin Worktree',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
      cwd: localRepo,
      workspaceStrategy: { type: 'worktree', startFromOrigin: true }
    })
    expect(fromOrigin.startedFromOrigin).toBe(true)
    const remoteFile = await readFile(
      path.join(fromOrigin.worktreePath!, 'REMOTE_ONLY.txt'),
      'utf8'
    )
    expect(remoteFile).toBe('from-origin\n')

    // Offline / no-remote repo honestly reports startedFromOrigin=false and falls back locally.
    const offlineRepo = await initTempGitRepo(path.join(tmpRoot, 'offline-repo'))
    const fromOffline = await bus.spawnSession(humanCaller(), {
      title: 'Offline Fallback',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
      cwd: offlineRepo,
      workspaceStrategy: { type: 'worktree', startFromOrigin: true }
    })
    expect(fromOffline.startedFromOrigin).toBe(false)

    // 2. existing_worktree valid attach + symlink/escape rejection.
    const existingWt = path.join(tmpRoot, 'existing-wt')
    await git(localRepo, ['worktree', 'add', '-b', 'feat/existing', existingWt, 'main'])
    const attached = await bus.spawnSession(humanCaller(), {
      title: 'Attached Existing',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
      cwd: localRepo,
      workspaceStrategy: { type: 'existing_worktree', worktreePath: existingWt }
    })
    expect(attached.worktreeBranch).toBe('feat/existing')

    // Symlink escaping outside registered worktrees MUST be rejected.
    const symlinkWt = path.join(tmpRoot, 'symlink-escape')
    await symlink(existingWt, symlinkWt)
    await expect(
      bus.spawnSession(humanCaller(), {
        title: 'Symlink Escape',
        executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
        cwd: localRepo,
        workspaceStrategy: { type: 'existing_worktree', worktreePath: symlinkWt }
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.WorktreeError })

    // 3. Setup scripts: success saves artifact; failure rolls back cleanly leaving 0 zombie leases.
    await db.insert(schema.projects).values([
      {
        id: 'proj-setup-ok',
        name: 'Setup OK',
        rootPath: offlineRepo,
        createdAt: 1,
        updatedAt: 1,
        lastOpenedAt: 1
      },
      {
        id: 'proj-setup-fail',
        name: 'Setup Fail',
        rootPath: path.join(tmpRoot, 'offline-repo-fail'),
        createdAt: 1,
        updatedAt: 1,
        lastOpenedAt: 1
      }
    ])
    projectConfigs.set('proj-setup-ok', {
      id: 'proj-setup-ok',
      name: 'Setup OK',
      rootPath: offlineRepo,
      pinned: false,
      archived: false,
      scripts: [
        {
          id: 's1',
          name: 'init-marker',
          command: 'echo "setup-ready" > .setup-ok',
          runOnWorktreeCreate: true
        }
      ],
      trackedFolders: [],
      defaultThreadEnvMode: 'worktree',
      defaultModelSelection: null,
      autoPull: false,
      projectIcon: null,
      createdAt: 1,
      updatedAt: 1
    })
    const okSpawn = await bus.spawnSession(humanCaller(), {
      title: 'Setup OK Session',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
      projectId: 'proj-setup-ok',
      cwd: offlineRepo,
      workspaceStrategy: { type: 'worktree', runSetupScript: true }
    })
    expect(okSpawn.setupArtifactId).toBeTruthy()
    expect(await readFile(path.join(okSpawn.worktreePath!, '.setup-ok'), 'utf8')).toContain(
      'setup-ready'
    )

    projectConfigs.set('proj-setup-fail', {
      id: 'proj-setup-fail',
      name: 'Setup Fail',
      rootPath: offlineRepo,
      pinned: false,
      archived: false,
      scripts: [
        {
          id: 's-bad',
          name: 'failing-step',
          command: 'echo "boom" >&2 && exit 42',
          runOnWorktreeCreate: true
        }
      ],
      trackedFolders: [],
      defaultThreadEnvMode: 'worktree',
      defaultModelSelection: null,
      autoPull: false,
      projectIcon: null,
      createdAt: 1,
      updatedAt: 1
    })
    const leasesBeforeFail = manager.listLeases().length
    await expect(
      bus.spawnSession(humanCaller(), {
        title: 'Setup Fail Session',
        executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
        projectId: 'proj-setup-fail',
        cwd: offlineRepo,
        workspaceStrategy: { type: 'worktree', runSetupScript: true }
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.WorktreeError })
    // Clean rollback ensured: no zombie worktree lease leaked!
    expect(manager.listLeases().length).toBe(leasesBeforeFail)
  })

  it('L009: mergeWorktree dryRun zero-side-effect conflict preflight, dirty target guard, merge strategies, and revert', async () => {
    const repoRoot = await initTempGitRepo(path.join(tmpRoot, 'repo-l009'), 'line1\n')

    // Spawn worker worktree & commit a clean feature change.
    const workerA = await bus.spawnSession(humanCaller('workspace-write'), {
      title: 'Worker Clean',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
      cwd: repoRoot,
      worktree: { slug: 'clean-merge' }
    })
    await writeFile(path.join(workerA.worktreePath!, 'feature.txt'), 'hello feature\n', 'utf8')
    await git(workerA.worktreePath!, ['add', 'feature.txt'])
    await git(workerA.worktreePath!, ['commit', '-m', 'add feature'])

    // Low-privilege caller MUST be blocked.
    await expect(
      bus.mergeWorktree(humanCaller('read-only'), {
        sourceSessionId: workerA.sessionId,
        strategy: 'ff-only'
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.PermissionEscalationForbidden })

    // Dirty target working tree MUST fail closed with WORKTREE_TARGET_DIRTY.
    await writeFile(path.join(repoRoot, 'uncommitted.tmp'), 'dirty\n', 'utf8')
    await expect(
      bus.mergeWorktree(humanCaller('workspace-write'), {
        sourceSessionId: workerA.sessionId,
        strategy: 'ff-only'
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.WorktreeTargetDirty })
    await rm(path.join(repoRoot, 'uncommitted.tmp'))

    // Dry-run succeeds cleanly without altering HEAD.
    const headBefore = await git(repoRoot, ['rev-parse', 'HEAD'])
    const dryOk = await bus.mergeWorktree(humanCaller('workspace-write'), {
      sourceSessionId: workerA.sessionId,
      strategy: 'squash',
      dryRun: true
    })
    expect(dryOk.ok).toBe(true)
    expect(dryOk.merged).toBe(false)
    expect(dryOk.hasConflicts).toBe(false)
    expect(await git(repoRoot, ['rev-parse', 'HEAD'])).toBe(headBefore)

    // Real squash merge + worktree cleanup succeeds and records preMergeHead.
    const merged = await bus.mergeWorktree(humanCaller('workspace-write'), {
      sourceSessionId: workerA.sessionId,
      strategy: 'squash',
      cleanupWorktree: true
    })
    expect(merged.ok).toBe(true)
    expect(merged.merged).toBe(true)
    expect(merged.preMergeHead).toBe(headBefore)
    expect(merged.mergeCommit).not.toBe(headBefore)
    expect(merged.cleanedUpWorktree).toBe(true)
    expect(await readFile(path.join(repoRoot, 'feature.txt'), 'utf8')).toBe('hello feature\n')

    // One-click revert restores preMergeHead cleanly.
    const reverted = await bus.revertWorktreeMerge(humanCaller('workspace-write'), {
      projectRoot: repoRoot,
      preMergeHead: merged.preMergeHead!
    })
    expect(reverted.reverted).toBe(true)
    expect(reverted.restoredHead).toBe(headBefore)

    // Conflict scenario: diverge README.md on main vs workerB.
    const workerB = await bus.spawnSession(humanCaller('workspace-write'), {
      title: 'Worker Conflict',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
      cwd: repoRoot,
      worktree: { slug: 'conflict-wt' }
    })
    await writeFile(path.join(workerB.worktreePath!, 'README.md'), 'worker side\n', 'utf8')
    await git(workerB.worktreePath!, ['add', 'README.md'])
    await git(workerB.worktreePath!, ['commit', '-m', 'worker edit'])

    await writeFile(path.join(repoRoot, 'README.md'), 'main side\n', 'utf8')
    await git(repoRoot, ['add', 'README.md'])
    await git(repoRoot, ['commit', '-m', 'main edit'])
    const mainConflictHead = await git(repoRoot, ['rev-parse', 'HEAD'])

    const conflictPreflight = await bus.mergeWorktree(humanCaller('workspace-write'), {
      sourceSessionId: workerB.sessionId,
      strategy: 'merge',
      dryRun: true
    })
    expect(conflictPreflight.ok).toBe(false)
    expect(conflictPreflight.hasConflicts).toBe(true)
    expect(conflictPreflight.conflicts.some((c) => c.path.includes('README.md'))).toBe(true)
    expect(conflictPreflight.conflictArtifactId).toBeTruthy()
    // Target repo remained byte-for-byte untouched!
    expect(await readFile(path.join(repoRoot, 'README.md'), 'utf8')).toBe('main side\n')
    expect(await git(repoRoot, ['rev-parse', 'HEAD'])).toBe(mainConflictHead)
    expect(await git(repoRoot, ['status', '--porcelain'])).toBe('')

    // Conflict with spawnConflictTask spawns a dedicated resolver worker.
    const withTask = await bus.mergeWorktree(humanCaller('workspace-write'), {
      sourceSessionId: workerB.sessionId,
      strategy: 'merge',
      dryRun: false,
      spawnConflictTask: true
    })
    expect(withTask.hasConflicts).toBe(true)
    expect(withTask.conflictTaskId).toBeTruthy()
  })

  it('L010: multi-repo atomic acquire, rollback on partial failure, aggregated diff, dirty-preserving release, and >8 guard', async () => {
    const repo1 = await initTempGitRepo(path.join(tmpRoot, 'multi-r1'), 'r1\n')
    const repo2 = await initTempGitRepo(path.join(tmpRoot, 'multi-r2'), 'r2\n')
    const repo3 = await initTempGitRepo(path.join(tmpRoot, 'multi-r3'), 'r3\n')
    const notARepo = path.join(tmpRoot, 'not-a-git-repo')
    await mkdir(notARepo, { recursive: true })

    // >8 trackedFolders without explicit repositories MUST fail closed to prevent disk explosion.
    const ninePaths = Array.from({ length: 9 }, (_, i) => path.join(tmpRoot, `r-${i}`))
    expect(() => resolveTargetMultiRepoList(ninePaths)).toThrowError(/exceeds|> 8/)
    expect(resolveTargetMultiRepoList(ninePaths, [ninePaths[0]!, ninePaths[1]!])).toEqual([
      ninePaths[0],
      ninePaths[1]
    ])

    const coordinator = new MultiRepoWorktreeCoordinator({
      store,
      worktreeManager: manager
    })

    // Atomic rollback: 3rd repo is not a git repo -> repos 1 & 2 worktrees MUST be rolled back!
    const leasesBeforeRollback = manager.listLeases().length
    await expect(
      coordinator.acquireMultiRepoWorktrees({
        sessionId: 'sess-rollback',
        runId: 'run-rollback',
        repositories: [repo1, repo2, notARepo],
        slug: 'atomic-fail'
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.WorktreeError })
    expect(manager.listLeases().length).toBe(leasesBeforeRollback)
    expect(await store.listSessionWorktrees('sess-rollback')).toEqual([])

    // Full 3-repo acquisition via SessionBusService + project trackedFolders.
    await db.insert(schema.projects).values({
      id: 'proj-multi',
      name: 'Multi Repo',
      rootPath: repo1,
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: 1
    })
    projectConfigs.set('proj-multi', {
      id: 'proj-multi',
      name: 'Multi Repo',
      rootPath: repo1,
      pinned: false,
      archived: false,
      scripts: [],
      trackedFolders: [repo1, repo2, repo3],
      defaultThreadEnvMode: 'worktree',
      defaultModelSelection: null,
      autoPull: false,
      projectIcon: null,
      createdAt: 1,
      updatedAt: 1
    })

    const multiSpawn = await bus.spawnSession(humanCaller(), {
      title: 'Multi Repo Session',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
      projectId: 'proj-multi',
      cwd: repo1,
      workspaceStrategy: { type: 'worktree', branch: 'cross-repo' }
    })
    const bindings = await store.listSessionWorktrees(multiSpawn.sessionId)
    expect(bindings.length).toBe(3)
    expect(bindings[0]?.primaryFlag).toBe(true)

    // Modify repo1 and repo2, leave repo3 clean.
    await writeFile(path.join(bindings[0]!.worktreePath, 'README.md'), 'r1-updated\n', 'utf8')
    await writeFile(
      path.join(bindings[1]!.worktreePath, 'new-file.ts'),
      'export const x = 1\n',
      'utf8'
    )

    const aggDiff = await bus.getMultiRepoWorktreeDiff(humanCaller(), multiSpawn.sessionId)
    expect(aggDiff.repositories.length).toBe(3)
    expect(aggDiff.totalChangedFiles).toBe(2)
    expect(aggDiff.repositories[0]?.patch).toContain('r1-updated')
    expect(aggDiff.repositories[1]?.patch).toContain('export const x = 1')

    // Mixed dirty/clean release: repo3 (clean) released, repo1 & repo2 (dirty) preserved!
    const releaseOutcome = await bus.releaseSessionWorktrees(multiSpawn.sessionId, { force: false })
    expect(releaseOutcome.released.length).toBe(1)
    expect(releaseOutcome.preservedDirty.length).toBe(2)
    expect((await store.listSessionWorktrees(multiSpawn.sessionId)).length).toBe(2)
  })
})
