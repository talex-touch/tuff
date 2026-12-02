import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../local-ai-cli/workspace-root', () => ({
  peekConversationWorkspaceRoot: () => undefined
}))

vi.mock('../project/project-store', () => ({
  getProject: () => null
}))

vi.mock('./conversation-store', () => ({
  getConversation: () => null
}))

import {
  assertContainedRepoTarget,
  assertSafeTurnReviewPath,
  captureWorkspaceGitTurnSnapshot,
  clearTurnSnapshotsForTests,
  diffWorkspaceGitTurnSnapshot,
  revertWorkspaceGitTurnFile
} from './workspace-git-turn-review'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      LC_ALL: 'C',
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  })
  return stdout
}

async function initRepo(root: string): Promise<void> {
  await git(root, ['init', '-b', 'main'])
  await git(root, ['config', 'user.name', 'Test Author'])
  await git(root, ['config', 'user.email', 'test@example.com'])
}

describe('workspace-git-turn-review', () => {
  const tempDirs: string[] = []

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    clearTurnSnapshotsForTests()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects path traversal, absolute paths, .git internals, control chars, and directory paths', () => {
    expect(assertSafeTurnReviewPath('/repo', 'src/index.ts')).toBe('src/index.ts')
    expect(assertSafeTurnReviewPath('/repo', '..notes.txt')).toBe('..notes.txt')

    const forbidden = [
      '',
      '../outside.txt',
      'src/../../outside.txt',
      'a\\..\\outside.txt',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      'C:/Windows/win.ini',
      '.git/config',
      '.git/HEAD',
      '.GIT/config',
      'sub/.git/config',
      'packages/a/.GIT/HEAD',
      'src/./index.ts',
      'src/dir/',
      'file\0name.ts',
      'file\nname.ts'
    ]
    for (const candidate of forbidden) {
      expect(() => assertSafeTurnReviewPath('/repo', candidate)).toThrow()
    }
  })

  it('rejects symlinks escaping repository root (leaf, broken leaf, and intermediate directory)', async () => {
    const repo = await makeTempDir('tuff-turn-symlink-repo-')
    const outside = await makeTempDir('tuff-turn-symlink-outside-')
    await initRepo(repo)

    await fs.writeFile(path.join(repo, 'tracked.txt'), 'original\n', 'utf8')
    await git(repo, ['add', 'tracked.txt'])
    await git(repo, ['commit', '-m', 'Initial'])

    const victimFile = path.join(outside, 'secret.txt')
    await fs.writeFile(victimFile, 'DO NOT TOUCH\n', 'utf8')

    // 1. Untracked leaf symlink pointing outside repo
    await fs.symlink(victimFile, path.join(repo, 'escape-leaf.txt'))
    const leafRevert = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'escape-leaf.txt',
      confirmDeleteUntracked: true
    })
    expect(leafRevert.ok).toBe(false)
    expect(leafRevert.code).toBe('GIT_SYMLINK_OUTSIDE_REPO')
    expect(await fs.readFile(victimFile, 'utf8')).toBe('DO NOT TOUCH\n')

    // 2. Broken symlink pointing outside repo
    await fs.symlink(path.join(outside, 'missing.txt'), path.join(repo, 'broken-escape.txt'))
    const brokenRevert = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'broken-escape.txt',
      confirmDeleteUntracked: true
    })
    expect(brokenRevert.ok).toBe(false)
    expect(brokenRevert.code).toBe('GIT_SYMLINK_OUTSIDE_REPO')

    // 3. Intermediate directory symlink pointing outside repo
    await fs.symlink(outside, path.join(repo, 'escape-dir'))
    const dirEscapeRevert = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'escape-dir/secret.txt',
      confirmDeleteUntracked: true
    })
    expect(dirEscapeRevert.ok).toBe(false)
    expect(dirEscapeRevert.code).toBe('GIT_SYMLINK_OUTSIDE_REPO')
    expect(await fs.readFile(victimFile, 'utf8')).toBe('DO NOT TOUCH\n')

    // 4. Direct helper check throws GIT_SYMLINK_OUTSIDE_REPO
    await expect(assertContainedRepoTarget(repo, 'escape-dir/secret.txt')).rejects.toThrow(
      /symlink/i
    )
  }, 15_000)

  it('neutralizes shell and git option injection payloads while handling dash-prefixed tracked files safely', async () => {
    const repo = await makeTempDir('tuff-turn-inject-repo-')
    await initRepo(repo)

    await fs.writeFile(path.join(repo, '-leading-dash.txt'), 'clean dash file\n', 'utf8')
    await git(repo, ['add', '--', '-leading-dash.txt'])
    await git(repo, ['commit', '-m', 'Add dash file'])

    const marker = path.join(repo, 'pwned-marker.txt')
    const injectionPayloads = [
      `--exec=touch ${marker}`,
      `; touch ${marker}`,
      `$(touch ${marker})`,
      `\`touch ${marker}\``,
      '--worktree',
      '--help'
    ]

    for (const payload of injectionPayloads) {
      const res = await revertWorkspaceGitTurnFile({
        cwd: repo,
        path: payload,
        confirmDeleteUntracked: true
      })
      expect(res.ok).toBe(false)
    }
    await expect(fs.stat(marker)).rejects.toThrow()

    // Legitimate tracked file starting with `-` reverts cleanly via `--` + literal pathspecs.
    await fs.writeFile(path.join(repo, '-leading-dash.txt'), 'mutated\n', 'utf8')
    const revertedDash = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: '-leading-dash.txt'
    })
    expect(revertedDash.ok).toBe(true)
    expect(revertedDash.mode).toBe('git-checkout')
    expect(await fs.readFile(path.join(repo, '-leading-dash.txt'), 'utf8')).toBe(
      'clean dash file\n'
    )
  }, 15_000)

  it('captures turn snapshots, diffs worktree accurately, falls back when baseline is absent, and safely reverts tracked/baseline/untracked files', async () => {
    const repo = await makeTempDir('tuff-turn-lifecycle-repo-')
    const otherRepo = await makeTempDir('tuff-turn-other-repo-')
    await initRepo(repo)
    await initRepo(otherRepo)

    await fs.writeFile(path.join(repo, 'tracked.ts'), 'export const a = 1\n', 'utf8')
    await fs.writeFile(path.join(repo, 'preexisting.ts'), 'export const b = 1\n', 'utf8')
    await git(repo, ['add', '-A'])
    await git(repo, ['commit', '-m', 'Initial commit'])

    // User already had uncommitted edits in `preexisting.ts` BEFORE the turn starts.
    await fs.writeFile(
      path.join(repo, 'preexisting.ts'),
      'export const b = 2 // user wip\n',
      'utf8'
    )

    // Fallback diff without baseline includes live dirty file.
    const fallbackDiff = await diffWorkspaceGitTurnSnapshot({ cwd: repo })
    expect(fallbackDiff.ok).toBe(true)
    expect(fallbackDiff.hasBaseline).toBe(false)
    expect(fallbackDiff.files).toHaveLength(1)
    expect(fallbackDiff.files[0]).toMatchObject({
      path: 'preexisting.ts',
      changedInTurn: true,
      revertStrategy: 'git-checkout'
    })

    // Capture turn baseline snapshot.
    const captured = await captureWorkspaceGitTurnSnapshot({ cwd: repo, turnId: 't-1' })
    expect(captured.ok).toBe(true)
    expect(captured.snapshot?.id).toContain('turn-t-1-')
    expect(captured.snapshot?.files).toHaveLength(1)
    expect(captured.snapshot?.files[0]).toMatchObject({
      path: 'preexisting.ts',
      hasBaselineContent: true,
      tracked: true
    })
    const snapshotId = captured.snapshot!.id

    // Immediately after capture, `preexisting.ts` has NOT changed during the turn.
    const unchangedDiff = await diffWorkspaceGitTurnSnapshot({ cwd: repo, snapshotId })
    expect(unchangedDiff.ok).toBe(true)
    expect(unchangedDiff.hasBaseline).toBe(true)
    expect(unchangedDiff.files[0]).toMatchObject({
      path: 'preexisting.ts',
      changedInTurn: false,
      hasBaselineContent: true,
      revertStrategy: 'restore-baseline'
    })

    // Cross-repo snapshot id is ignored cleanly (falls back to otherRepo live status).
    const crossRepoDiff = await diffWorkspaceGitTurnSnapshot({ cwd: otherRepo, snapshotId })
    expect(crossRepoDiff.ok).toBe(true)
    expect(crossRepoDiff.hasBaseline).toBe(false)

    // Simulate an AI turn: modifies tracked.ts, further edits preexisting.ts, and adds new-file.ts.
    await fs.writeFile(path.join(repo, 'tracked.ts'), 'export const a = 99\n', 'utf8')
    await fs.writeFile(
      path.join(repo, 'preexisting.ts'),
      'export const b = 99 // agent edit\n',
      'utf8'
    )
    await fs.writeFile(path.join(repo, 'new-file.ts'), 'export const c = 3\n', 'utf8')
    await fs.mkdir(path.join(repo, 'nested-dir'))
    await fs.writeFile(path.join(repo, 'nested-dir', 'child.txt'), 'hi\n', 'utf8')

    const turnDiff = await diffWorkspaceGitTurnSnapshot({ cwd: repo, snapshotId })
    expect(turnDiff.ok).toBe(true)
    expect(turnDiff.hasBaseline).toBe(true)
    const byPath = new Map(turnDiff.files.map((item) => [item.path, item]))
    expect(byPath.get('preexisting.ts')).toMatchObject({
      changedInTurn: true,
      hasBaselineContent: true,
      revertStrategy: 'restore-baseline'
    })
    expect(byPath.get('tracked.ts')).toMatchObject({
      changedInTurn: true,
      hasBaselineContent: false,
      revertStrategy: 'git-checkout'
    })
    expect(byPath.get('new-file.ts')).toMatchObject({
      changedInTurn: true,
      introducedUntracked: true,
      revertStrategy: 'remove-untracked'
    })

    // 1. Reverting `preexisting.ts` restores exact pre-turn user WIP (not HEAD!).
    const restoredBaseline = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'preexisting.ts',
      snapshotId
    })
    expect(restoredBaseline.ok).toBe(true)
    expect(restoredBaseline.mode).toBe('restored-baseline')
    expect(await fs.readFile(path.join(repo, 'preexisting.ts'), 'utf8')).toBe(
      'export const b = 2 // user wip\n'
    )

    // 2. Reverting `tracked.ts` restores HEAD via safe `git checkout --`.
    const revertedTracked = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'tracked.ts',
      snapshotId
    })
    expect(revertedTracked.ok).toBe(true)
    expect(revertedTracked.mode).toBe('git-checkout')
    expect(await fs.readFile(path.join(repo, 'tracked.ts'), 'utf8')).toBe('export const a = 1\n')

    // 3. Reverting staged tracked file with `restoreStaged: true` resets both index & worktree.
    await fs.writeFile(path.join(repo, 'tracked.ts'), 'export const a = 123\n', 'utf8')
    await git(repo, ['add', 'tracked.ts'])
    const revertedStaged = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'tracked.ts',
      restoreStaged: true
    })
    expect(revertedStaged.ok).toBe(true)
    expect(revertedStaged.mode).toBe('git-checkout')
    expect(await fs.readFile(path.join(repo, 'tracked.ts'), 'utf8')).toBe('export const a = 1\n')
    expect(revertedStaged.status?.stagedCount).toBe(0)

    // 4. Untracked file requires explicit `confirmDeleteUntracked: true`.
    const deniedUntracked = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'new-file.ts',
      snapshotId
    })
    expect(deniedUntracked.ok).toBe(false)
    expect(deniedUntracked.code).toBe('GIT_CONFIRM_DELETE_UNTRACKED_REQUIRED')
    expect(await fs.readFile(path.join(repo, 'new-file.ts'), 'utf8')).toBe('export const c = 3\n')

    const removedUntracked = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'new-file.ts',
      snapshotId,
      confirmDeleteUntracked: true
    })
    expect(removedUntracked.ok).toBe(true)
    expect(removedUntracked.mode).toBe('removed-untracked')
    await expect(fs.stat(path.join(repo, 'new-file.ts'))).rejects.toThrow()

    // 5. Newly added staged file (status: 'added', staged: true, untracked: false) reports
    //    `remove-untracked` and requires `confirmDeleteUntracked: true` to unstage + delete.
    await fs.writeFile(path.join(repo, 'newly-staged.ts'), 'export const added = true\n', 'utf8')
    await git(repo, ['add', 'newly-staged.ts'])
    const stagedAddedDiff = await diffWorkspaceGitTurnSnapshot({ cwd: repo, snapshotId })
    const stagedAddedEntry = stagedAddedDiff.files.find((item) => item.path === 'newly-staged.ts')
    expect(stagedAddedEntry).toMatchObject({
      status: 'added',
      staged: true,
      untracked: false,
      changedInTurn: true,
      introducedUntracked: true,
      revertStrategy: 'remove-untracked'
    })

    const deniedStagedAdded = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'newly-staged.ts',
      snapshotId,
      restoreStaged: true
    })
    expect(deniedStagedAdded.ok).toBe(false)
    expect(deniedStagedAdded.code).toBe('GIT_CONFIRM_DELETE_UNTRACKED_REQUIRED')
    expect(await fs.readFile(path.join(repo, 'newly-staged.ts'), 'utf8')).toBe(
      'export const added = true\n'
    )

    const removedStagedAdded = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'newly-staged.ts',
      snapshotId,
      confirmDeleteUntracked: true,
      restoreStaged: true
    })
    expect(removedStagedAdded.ok).toBe(true)
    expect(removedStagedAdded.mode).toBe('removed-untracked')
    expect(removedStagedAdded.status?.stagedCount).toBe(0)
    await expect(fs.stat(path.join(repo, 'newly-staged.ts'))).rejects.toThrow()

    // 6. Refuses to delete an untracked directory directly.
    const deniedDir = await revertWorkspaceGitTurnFile({
      cwd: repo,
      path: 'nested-dir',
      confirmDeleteUntracked: true
    })
    expect(deniedDir.ok).toBe(false)
    expect(deniedDir.code).toBe('GIT_UNTRACKED_DIR_REFUSED')
  }, 20_000)
})
